import mongoose from "mongoose";
import CustomerProfile from "../../models/customer/customer.model.js";
import ApiError from "../../utils/apiError.js";

function validateAddress(addr) {
  if (!addr || typeof addr !== "object" || Array.isArray(addr)) {
    throw new ApiError(400, "Each address must be an object");
  }
  const limits = {
    _id: 24,
    label: 40,
    fullName: 120,
    line1: 250,
    line2: 250,
    city: 100,
    state: 100,
    postalCode: 24,
    country: 100,
    phone: 40,
  };
  for (const [field, limit] of Object.entries(limits)) {
    if (addr[field] === undefined) continue;
    if (typeof addr[field] !== "string") {
      throw new ApiError(400, `Address field "${field}" must be a string`);
    }
    if (addr[field].length > limit) throw new ApiError(400, `Address field "${field}" is too long`);
  }
  if (addr.isDefault !== undefined && typeof addr.isDefault !== "boolean") {
    throw new ApiError(400, 'Address field "isDefault" must be a boolean');
  }
}

/**
 * Helper to look up a customerUser document by id, _id (string), or _id (ObjectId)
 */
async function findCustomerUserDoc(db, authUserId) {
  const orConditions = [{ id: authUserId }, { _id: authUserId }];
  if (mongoose.Types.ObjectId.isValid(authUserId)) {
    orConditions.push({ _id: new mongoose.Types.ObjectId(authUserId) });
  }
  return await db.collection("customerUser").findOne({ $or: orConditions });
}

/**
 * Get current customer profile details (merging Better Auth user data and Mongoose addresses)
 */
export const getCustomerProfile = async (req, res, next) => {
  try {
    const authUserId = req.customer?.id;
    if (!authUserId) {
      throw new ApiError(401, "Unauthorized: Invalid customer session");
    }

    const db = mongoose.connection.db;
    if (!db) {
      throw new ApiError(500, "Database connection unavailable");
    }

    const userDoc = await findCustomerUserDoc(db, authUserId);
    const profileDoc = await CustomerProfile.findOne({ authUserId });

    const responseData = {
      id: authUserId,
      phoneNumber: userDoc?.phoneNumber ?? req.customer?.phoneNumber ?? "",
      name: userDoc?.name ?? req.customer?.name ?? "",
      email: profileDoc?.contactEmail ?? userDoc?.email ?? req.customer?.email ?? "",
      addresses: profileDoc?.addresses || [],
      createdAt: userDoc?.createdAt || req.customer?.createdAt,
      updatedAt: userDoc?.updatedAt || req.customer?.updatedAt,
    };

    res.status(200).json({
      success: true,
      message: "Customer profile retrieved successfully",
      data: responseData,
    });
  } catch (err) {
    next(err);
  }
};

/**
 * Update customer profile details (name, email, address) in a single request.
 */
export const updateCustomerProfile = async (req, res, next) => {
  try {
    const authUserId = req.customer?.id;
    if (!authUserId) {
      throw new ApiError(401, "Unauthorized: Invalid customer session");
    }

    const { name, email, address, addresses } = req.body || {};
    const maxAddresses = 20;
    if (addresses !== undefined && !Array.isArray(addresses)) {
      throw new ApiError(400, "Addresses must be an array");
    }
    if (addresses?.length > maxAddresses) {
      throw new ApiError(400, `You can save up to ${maxAddresses} addresses`);
    }
    if (addresses !== undefined) {
      for (const savedAddress of addresses) validateAddress(savedAddress);
      const ids = addresses.map(({ _id }) => _id?.toLowerCase()).filter(Boolean);
      if (new Set(ids).size !== ids.length) throw new ApiError(400, "Duplicate address IDs");
      if (addresses.filter(({ isDefault }) => isDefault).length > 1) {
        throw new ApiError(400, "Select one default address");
      }
    } else if (address !== undefined) validateAddress(address);
    const db = mongoose.connection.db;
    if (!db) {
      throw new ApiError(500, "Database connection unavailable");
    }

    const updatesToUser = {};
    let contactEmail;

    // Validate and handle name update
    if (name !== undefined) {
      if (typeof name !== "string" || name.length > 120) {
        throw new ApiError(400, "Invalid name format");
      }
      updatesToUser.name = name.trim();
    }

    // Validate and handle email update
    if (email !== undefined) {
      if (typeof email !== "string" || email.length > 254) {
        throw new ApiError(400, "Invalid email format");
      }
      const trimmedEmail = email.trim().toLowerCase();
      if (trimmedEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedEmail)) {
        throw new ApiError(400, "Please enter a valid email address");
      }

      contactEmail = trimmedEmail;
    }

    const previousUserDoc = await findCustomerUserDoc(db, authUserId);

    let session = null;
    let inTransaction = false;
    try {
      session = await mongoose.startSession();
      session.startTransaction();
      inTransaction = true;
    } catch {
      session = null;
      inTransaction = false;
    }

    let profileDoc;

    try {
      // Perform user update in customerUser collection if there are user fields to update
      if (Object.keys(updatesToUser).length > 0) {
        updatesToUser.updatedAt = new Date();
        const orConditions = [{ id: authUserId }, { _id: authUserId }];
        if (mongoose.Types.ObjectId.isValid(authUserId)) {
          orConditions.push({ _id: new mongoose.Types.ObjectId(authUserId) });
        }
        await db
          .collection("customerUser")
          .updateOne(
            { $or: orConditions },
            { $set: updatesToUser },
            inTransaction && session ? { session } : {}
          );
      }

      profileDoc = await CustomerProfile.findOne({ authUserId }).session(
        inTransaction && session ? session : null
      );
      if (!profileDoc) {
        profileDoc = new CustomerProfile({ authUserId, addresses: [] });
      }
      if (contactEmail !== undefined) profileDoc.contactEmail = contactEmail;

      if (Array.isArray(addresses)) {
        // Direct replace of addresses array
        const storedIds = new Map(profileDoc.addresses.map(({ _id }) => [String(_id), _id]));
        profileDoc.addresses = addresses.map((addr) => ({
          _id: storedIds.get(addr._id?.toLowerCase()),
          label: addr.label || "Home",
          fullName: (addr.fullName || "").trim(),
          line1: (addr.line1 || "").trim(),
          line2: (addr.line2 || "").trim(),
          city: (addr.city || "").trim(),
          state: (addr.state || "").trim(),
          postalCode: (addr.postalCode || "").trim(),
          country: addr.country || "India",
          phone: addr.phone || "",
          isDefault: Boolean(addr.isDefault),
        }));
      } else if (address && typeof address === "object") {
        // Single address passed - update or append primary address
        const formattedAddress = {
          label: address.label || "Home",
          fullName: (address.fullName ?? profileDoc.addresses[0]?.fullName ?? "").trim(),
          line1: (address.line1 || "").trim(),
          line2: (address.line2 || "").trim(),
          city: (address.city || "").trim(),
          state: (address.state || "").trim(),
          postalCode: (address.postalCode || "").trim(),
          country: address.country || "India",
          phone: address.phone ?? profileDoc.addresses[0]?.phone ?? "",
          isDefault: true,
        };

        if (!profileDoc.addresses || profileDoc.addresses.length === 0) {
          profileDoc.addresses = [formattedAddress];
        } else {
          // Replace primary address or set first element
          profileDoc.addresses[0] = { ...formattedAddress, _id: profileDoc.addresses[0]._id };
          for (const otherAddress of profileDoc.addresses.slice(1)) otherAddress.isDefault = false;
        }
      }

      if (profileDoc.isModified()) {
        await profileDoc.save(inTransaction && session ? { session } : {});
      }

      if (inTransaction && session) {
        await session.commitTransaction();
      }
    } catch (writeErr) {
      if (inTransaction && session) {
        await session.abortTransaction();
      } else if (Object.keys(updatesToUser).length > 0 && previousUserDoc) {
        // Fallback manual rollback for customerUser updates when MongoDB transactions are unavailable
        const rollbackFields = {};
        if (updatesToUser.name !== undefined) rollbackFields.name = previousUserDoc.name ?? "";
        if (updatesToUser.updatedAt !== undefined)
          rollbackFields.updatedAt = previousUserDoc.updatedAt;

        const orConditions = [{ id: authUserId }, { _id: authUserId }];
        if (mongoose.Types.ObjectId.isValid(authUserId)) {
          orConditions.push({ _id: new mongoose.Types.ObjectId(authUserId) });
        }
        await db
          .collection("customerUser")
          .updateOne({ $or: orConditions }, { $set: rollbackFields });
      }
      throw writeErr;
    } finally {
      if (session) {
        session.endSession();
      }
    }

    // Fetch updated user document
    const updatedUserDoc = await findCustomerUserDoc(db, authUserId);

    const responseData = {
      id: authUserId,
      phoneNumber: updatedUserDoc?.phoneNumber ?? req.customer?.phoneNumber ?? "",
      name: updatedUserDoc?.name ?? updatesToUser.name ?? req.customer?.name ?? "",
      email: profileDoc?.contactEmail ?? updatedUserDoc?.email ?? req.customer?.email ?? "",
      addresses: profileDoc?.addresses || [],
      createdAt: updatedUserDoc?.createdAt || req.customer?.createdAt,
      updatedAt: updatedUserDoc?.updatedAt || req.customer?.updatedAt,
    };

    res.status(200).json({
      success: true,
      message: "Customer profile updated successfully",
      data: responseData,
    });
  } catch (err) {
    next(err);
  }
};
