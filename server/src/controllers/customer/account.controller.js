import mongoose from "mongoose";
import CustomerProfile from "../../models/customer/customer.model.js";
import Cart from "../../models/customer/cart.model.js";
import Wishlist from "../../models/customer/wishlist.model.js";
import DeviceToken from "../../models/customer/deviceToken.model.js";
import Review from "../../models/customer/review.model.js";
import ApiError from "../../utils/apiError.js";
import { getCustomerAuth } from "../../config/customerAuth.js";
import { config } from "../../config/config.js";
import { isMasterOtpMatch } from "../../utils/masterOtp.js";

const getCustomerUserFilter = (authUserId) => {
  const filters = [{ id: authUserId }, { _id: authUserId }];
  if (mongoose.Types.ObjectId.isValid(authUserId)) {
    filters.push({ _id: new mongoose.Types.ObjectId(authUserId) });
  }
  return { $or: filters };
};

/**
 * Delete the authenticated customer's account after phone OTP verification.
 */
export const deleteMyAccount = async (req, res, next) => {
  try {
    const authUserId = req.customer?.id;
    const phoneNumber = req.customer?.phoneNumber;

    if (!authUserId || !phoneNumber) {
      throw new ApiError(401, "Unauthorized: Invalid customer session");
    }

    try {
      const auth = getCustomerAuth();
      const code = req.body.otp;
      if (isMasterOtpMatch(code, phoneNumber)) {
        const { internalAdapter } = await auth.$context;
        const identifier = `phone-number-otp-${phoneNumber}`;
        const challenge = await internalAdapter.findVerificationValue(identifier);
        if (challenge?.expiresAt > new Date()) {
          await internalAdapter.updateVerificationByIdentifier(identifier, { value: `${code}:0` });
        }
      }
      await auth.api.consumePhoneNumberOTP({
        body: { phoneNumber, code },
      });
    } catch (error) {
      if ([400, 403].includes(error.statusCode))
        throw new ApiError(401, "Incorrect or expired verification code", "OTP_INVALID");
      throw error;
    }

    const db = mongoose.connection.db;
    if (!db) {
      throw new ApiError(500, "Database connection unavailable");
    }

    const session = await mongoose.startSession();
    try {
      session.startTransaction();

      const sessionUserIds = [authUserId];
      if (mongoose.Types.ObjectId.isValid(authUserId)) {
        sessionUserIds.push(new mongoose.Types.ObjectId(authUserId));
      }
      const authReference = { userId: { $in: sessionUserIds } };

      const profile = await CustomerProfile.findOne({ authUserId }).session(session);
      if (profile) {
        await Cart.deleteMany({ customer: profile._id }, { session });
        await Wishlist.deleteMany({ customer: profile._id }, { session });
        await DeviceToken.deleteMany({ customer: profile._id }, { session });
      }
      await Review.deleteMany({ customerAuthUserId: authUserId }, { session });
      await CustomerProfile.deleteOne({ authUserId }, { session });

      // Order snapshots are retained for fulfillment, refunds and financial records.
      await db.collection("customerSession").deleteMany(authReference, { session });
      await db.collection("customerAccount").deleteMany(authReference, { session });
      await db.collection("customerVerification").deleteMany(
        {
          identifier: {
            $in: [`phone-number-otp-${phoneNumber}`, phoneNumber],
          },
        },
        { session }
      );

      const deletedUser = await db
        .collection("customerUser")
        .deleteOne(getCustomerUserFilter(authUserId), { session });

      if (deletedUser.deletedCount === 0) {
        throw new ApiError(404, "Customer not found");
      }

      await session.commitTransaction();
    } catch (err) {
      await session.abortTransaction();
      throw err;
    } finally {
      await session.endSession();
    }

    const { maxAge: _maxAge, ...cookieOptions } = config.cookieOptions;
    res.clearCookie("better-auth.session_token", cookieOptions);
    res.clearCookie("__Secure-better-auth.session_token", cookieOptions);
    res.clearCookie("better-auth.session_data", cookieOptions);
    res.clearCookie("__Secure-better-auth.session_data", cookieOptions);

    res.status(200).json({ success: true, message: "Account deleted" });
  } catch (err) {
    next(err);
  }
};
