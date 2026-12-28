import mongoose from "mongoose";
import { objectId } from "../../validations/shared.js";
import ApiError from "../../utils/apiError.js";
import {
  customerDisplayName,
  customerView,
  writeCustomerName,
} from "../../services/customerIdentity.js";
import {
  deliveryAddressSchema,
  profileUpdateSchema,
} from "../../validations/customer/profile.validation.js";

const addressFields = [
  "type",
  "label",
  "fullName",
  "phone",
  "line1",
  "line2",
  "city",
  "state",
  "postalCode",
  "country",
];

function parsed(schema, input) {
  const result = schema.safeParse(input);
  if (result.success) return result.data;
  const error = new ApiError(
    400,
    result.error.issues.map((issue) => issue.message).join(", "),
    "PROFILE_VALIDATION"
  );
  error.fields = Object.fromEntries(
    result.error.issues.map(({ path, message }) => [path[0], message])
  );
  throw error;
}

function prepareAddress(entry, stored) {
  if (entry._id != null && (!stored || String(stored._id) !== entry._id))
    throw new ApiError(400, "Address does not belong to this customer", "INVALID_ADDRESS_ID");
  if (entry.isDefault !== undefined && typeof entry.isDefault !== "boolean")
    throw new ApiError(400, "Invalid default address flag");

  if (stored && addressFields.every((field) => (entry[field] ?? "") === (stored[field] ?? ""))) {
    return { ...stored.toObject(), isDefault: entry.isDefault === true };
  }

  const value = parsed(deliveryAddressSchema, entry);
  const type = value.type || (/^(work|office)$/i.test(value.label || "") ? "work" : "home");
  return {
    ...value,
    _id: stored?._id,
    type,
    label: value.type || !stored?.label ? (type === "work" ? "Work" : "Home") : stored.label,
    country: "India",
    isDefault: value.isDefault === true,
  };
}

export const getCustomerProfile = (req, res) => {
  res.json({
    success: true,
    message: "Customer profile retrieved successfully",
    data: customerView(req.customer, req.customerProfile),
  });
};

export const updateCustomerProfile = async (req, res, next) => {
  try {
    const input = req.body || {};
    const { name, email, address, addresses, addressVersion } = parsed(profileUpdateSchema, {
      ...input,
      ...(typeof input.email === "string" && { email: input.email.trim().toLowerCase() }),
    });
    const profile = req.customerProfile;
    if (addressVersion !== undefined && addressVersion !== (profile.__v ?? 0))
      throw new ApiError(409, "Your profile changed. Reload before saving.", "PROFILE_CHANGED");

    let sharedName = name;
    if (name !== undefined) profile.fullName = name;
    if (email !== undefined) profile.contactEmail = email;
    if (addresses !== undefined || address) {
      const current = new Map(profile.addresses.map((saved) => [String(saved._id), saved]));
      const primary = profile.addresses.find((saved) => saved.isDefault) ?? profile.addresses[0];
      const entries = addresses ?? [
        { ...address, isDefault: true },
        ...profile.addresses
          .filter((saved) => saved !== primary)
          .map((saved) => ({
            ...saved.toObject(),
            _id: String(saved._id),
            isDefault: false,
          })),
      ];
      const updated = entries.map((entry, index) => {
        const input =
          entry._id === undefined
            ? entry
            : { ...entry, _id: parsed(objectId, entry._id).toLowerCase() };
        return prepareAddress(input, address && index === 0 ? primary : current.get(input._id));
      });
      const ids = updated
        .map((entry) => entry._id)
        .filter(Boolean)
        .map(String);
      if (ids.length !== new Set(ids).size) throw new ApiError(400, "Duplicate address IDs");
      if (updated.filter((entry) => entry.isDefault).length > 1)
        throw new ApiError(400, "Select one default address");
      if (updated.length && !updated.some((entry) => entry.isDefault)) updated[0].isDefault = true;
      const firstNewAddress = updated.find((entry) => !entry._id);
      if (firstNewAddress && !customerDisplayName(req.customer, profile)) {
        sharedName = firstNewAddress.fullName;
        profile.fullName = sharedName;
      }
      profile.addresses = updated;
    }
    if (sharedName !== undefined) {
      await mongoose.connection.transaction(async (session) => {
        await writeCustomerName(req.customer.id, sharedName, session);
        if (profile.isModified()) await profile.save({ session });
      });
    } else if (profile.isModified()) {
      await profile.save();
    }

    res.json({
      success: true,
      message: "Customer profile updated successfully",
      data: customerView({ ...req.customer, name: sharedName ?? req.customer.name }, profile),
    });
  } catch (error) {
    next(error);
  }
};
