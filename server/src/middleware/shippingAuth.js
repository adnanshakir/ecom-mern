import { authenticate } from "./authenticate.middleware.js";
import { authorize } from "./authorize.middleware.js";
import { authenticateCustomer } from "./authenticateCustomer.middleware.js";
const fulfillmentRole = authorize("admin", "super_admin");
export const fulfillmentAdmin = [authenticate, fulfillmentRole];
export function shipmentReader(req, res, next) {
  return authenticate(req, res, (error) => {
    if (!error) return fulfillmentRole(req, res, next);
    if (error.statusCode !== 401) return next(error);
    return authenticateCustomer(req, res, next);
  });
}
