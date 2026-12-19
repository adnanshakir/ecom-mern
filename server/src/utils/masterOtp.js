import { config } from "../config/config.js";

// ============================================================================
// WARNING: DEV/TESTING MASTER OTP BYPASS.
// MUST BE DISABLED (ALLOW_MASTER_OTP=false or unset) BEFORE ANY REAL CUSTOMER TRAFFIC!
// ============================================================================

/**
 * Checks if Master OTP is enabled via environment variables and if the submitted code matches.
 *
 * @param {string} submittedCode - The OTP code provided by the user.
 * @returns {boolean} True if Master OTP is enabled and code matches; false otherwise.
 */
export function isMasterOtpMatch(submittedCode) {
  const isAllowed = config.masterOtp.isAllowed;
  const masterCode = config.masterOtp.masterCode;

  if (config.isProduction) {
    return false;
  }

  if (!isAllowed || !masterCode || !submittedCode || typeof submittedCode !== "string") {
    return false;
  }

  return submittedCode.trim() === masterCode;
}
