import { fromNodeHeaders } from "better-auth/node";
import { getCustomerAuth } from "../config/customerAuth.js";
import { customerView, resolveCustomerProfile } from "../services/customerIdentity.js";
import ApiError from "../utils/apiError.js";

export const authenticateCustomerSession = async (req, res, next) => {
  res.set("Cache-Control", "private, no-store");
  try {
    const customerAuth = getCustomerAuth();
    const session = await customerAuth.api.getSession({
      headers: fromNodeHeaders(req.headers),
    });

    if (!session || !session.user) {
      throw new ApiError(401, "Unauthorized: Invalid or expired customer session");
    }

    const customerProfile = await resolveCustomerProfile(session.user.id);
    req.customer = customerView(session.user, customerProfile);
    req.customerProfile = customerProfile;
    const { id, createdAt, updatedAt, expiresAt } = session.session;
    req.session = { id, createdAt, updatedAt, expiresAt };
    next();
  } catch (err) {
    next(err);
  }
};

export const authenticateCustomer = (req, res, next) =>
  authenticateCustomerSession(req, res, (error) => {
    if (error) return next(error);
    if (req.customerProfile.isActive === false) {
      return next(new ApiError(403, "Customer account has been deactivated"));
    }
    next();
  });
