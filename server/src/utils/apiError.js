export default class ApiError extends Error {
  constructor(statusCode, message, code) {
    super(message);

    this.statusCode = statusCode;
    this.success = false;
    if (code) {
      this.code = code;
    }

    Error.captureStackTrace(this, this.constructor);
  }
}
