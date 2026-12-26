export class SmsDeliveryError extends Error {
  constructor(category, details = {}) {
    super("SMS delivery could not be confirmed");
    this.name = "SmsDeliveryError";
    this.category = category;
    this.httpStatus = details.httpStatus;
    this.providerCode = details.providerCode;
  }
}
