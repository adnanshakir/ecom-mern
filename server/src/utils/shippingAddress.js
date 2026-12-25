import ApiError from "./apiError.js";

export function assertDomesticAddress(address) {
  if (
    !["india", "in"].includes(address?.country?.trim().toLowerCase()) ||
    !/^[1-9]\d{5}$/.test(address?.postalCode?.trim())
  ) {
    throw new ApiError(
      400,
      "Select an Indian delivery address with a valid pincode",
      "INVALID_DELIVERY_ADDRESS"
    );
  }
}

export function normalizeShippingAddress(address) {
  assertDomesticAddress(address);
  const fullName = address.fullName?.trim();
  const line1 = address.line1?.trim();
  const city = address.city?.trim();
  const mobile = /^(?:\+?91)?([6-9]\d{9})$/.exec((address.phone || "").replace(/[\s()-]/g, ""));
  if (!fullName || !line1 || !city || !mobile) {
    throw new ApiError(
      422,
      "Enter the recipient name, street address, city and a valid Indian mobile number",
      "INCOMPLETE_DELIVERY_ADDRESS"
    );
  }
  return {
    fullName,
    line1,
    line2: address.line2?.trim() || "",
    city,
    state: address.state?.trim() || "",
    postalCode: address.postalCode.trim(),
    country: "India",
    phone: "+91" + mobile[1],
  };
}
