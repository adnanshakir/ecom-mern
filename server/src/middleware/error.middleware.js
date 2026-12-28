import { config } from "../config/config.js";
import ApiError from "../utils/apiError.js";

function redactDiagnostic(value) {
  if (typeof value !== "string") return undefined;
  let result = value.slice(0, 16_384);
  for (const [key, secret] of Object.entries(process.env)) {
    if (
      /(?:token|secret|password|api_?key|private_?key|credential|mongo.*(?:uri|url))/i.test(key) &&
      secret?.length >= 4
    ) {
      result = result.replaceAll(secret, "[REDACTED]");
    }
  }
  return result
    .replace(/\b(?:https?|mongodb(?:\+srv)?):\/\/[^\s"'<>]+/gi, "[REDACTED URL]")
    .replace(/\b(Bearer|Basic)\s+[\w+/.=~-]+/gi, "$1 [REDACTED]")
    .replace(/\beyJ[\w-]+\.[\w-]+\.[\w-]+\b/g, "[REDACTED]")
    .replace(
      /((?:["']?[\w-]*(?:authorization|cookie|password|token|secret|api[-_]?key|otp)["']?)\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^,\s;}]+)/gi,
      "$1[REDACTED]"
    )
    .replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, "[REDACTED EMAIL]");
}

export const notFound = (req, res, next) => {
  next(new ApiError(404, "Route not found"));
};

export const errorHandler = (err, req, res, next) => {
  if (res.headersSent) return next(err);
  let statusCode =
    Number.isInteger(err.statusCode) && err.statusCode >= 400 && err.statusCode < 600
      ? err.statusCode
      : 500;
  let message =
    err instanceof ApiError && statusCode !== 500 ? err.message : "Internal Server Error";
  if (err.type === "entity.parse.failed") message = "Invalid request body";
  if (err.type === "entity.too.large") message = "Request body exceeds the size limit";

  // Handle Multer upload errors (e.g. file size limit exceeded)
  if (err.name === "MulterError" || err.code === "LIMIT_FILE_SIZE") {
    statusCode = 400;
    if (err.code === "LIMIT_FILE_SIZE") {
      message = "File size exceeds maximum limit of 5MB. Please upload an image smaller than 5MB.";
    } else {
      message = `Upload error: ${err.message}`;
    }
  }

  // Handle Mongoose CastError (e.g. invalid ObjectId format)
  if (err.name === "CastError") {
    statusCode = 400;
    message = `Invalid format for field '${err.path}'`;
  }
  if (err.name === "ValidationError") {
    statusCode = 400;
    const fields = Object.keys(err.errors || {})
      .slice(0, 5)
      .join(", ");
    message = fields ? `Invalid fields: ${fields}` : "Invalid request fields";
  }

  if (err.name === "VersionError") {
    statusCode = 409;
    message = "The record changed while it was being updated. Please retry.";
  }

  // Handle Mongoose Duplicate Key Error (E11000)
  if (err.code === 11000) {
    statusCode = 400;
    const field = Object.keys(err.keyValue || {})[0] || "field";
    message = `Duplicate value for ${field}. Please use another value.`;
  }

  if (statusCode >= 500 && !config.isTest) {
    console.error("Request failed", {
      method: req.method,
      status: statusCode,
      type: err.name,
      code: err.code,
      message: redactDiagnostic(err.message),
      stack: redactDiagnostic(err.stack),
    });
  }

  res.status(statusCode).json({
    success: false,
    message,
    ...(err instanceof ApiError && err.code && { code: err.code }),
    ...(err instanceof ApiError && err.fields && { fields: err.fields }),
  });
};
