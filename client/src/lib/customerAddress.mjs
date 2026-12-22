export function mobileDigits(value) {
  if (typeof value !== "string") return "";
  const trimmed = value.trim();
  if (!/^(?:\+91[ -]?)?[6-9][0-9 -]*$/.test(trimmed)) return "";
  const digits = trimmed.replace(/^\+91[ -]?/, "").replace(/[ -]/g, "");
  return /^[6-9]\d{9}$/.test(digits) ? digits : "";
}

export function addressDraft(user, address) {
  return {
    fullName: user?.name || "",
    line1: "",
    line2: "",
    city: "",
    state: "",
    postalCode: "",
    country: "India",
    ...address,
    phone: mobileDigits(address ? address.phone : user?.phoneNumber),
    type: address?.type || (/^(work|office)$/i.test(address?.label || "") ? "work" : "home"),
  };
}

export function addressLabel(address) {
  return address.label || (address.type === "work" ? "Work" : "Home");
}

export function validateAddress(draft) {
  const errors = {};
  const address = { ...draft };
  for (const key of ["fullName", "line1", "line2", "city", "state", "postalCode", "phone"])
    address[key] = address[key]?.trim() || "";

  if (
    !/\p{L}/u.test(address.fullName) ||
    !/^[\p{L}\p{M} .’'-]+$/u.test(address.fullName) ||
    address.fullName.length > 120
  )
    errors.fullName = "Enter a valid full name";
  if (!mobileDigits(address.phone)) errors.phone = "Enter a valid 10-digit Indian mobile number";
  if (!/^[1-9]\d{5}$/.test(address.postalCode))
    errors.postalCode = "Enter a six-digit pincode starting with 1–9";
  for (const field of ["city", "state"]) {
    if (
      !/\p{L}/u.test(address[field]) ||
      /[\p{Cc}]/u.test(address[field]) ||
      address[field].length > 100
    )
      errors[field] = "Enter a valid " + field;
  }
  if (!address.line1 || address.line1.length > 250 || /[\p{Cc}]/u.test(address.line1))
    errors.line1 = "Enter a valid address";
  if (address.line2.length > 250 || /[\p{Cc}]/u.test(address.line2))
    errors.line2 = "Enter a valid address";
  if (!["home", "work"].includes(address.type)) errors.type = "Choose Home or Work";
  address.phone = "+91" + mobileDigits(address.phone);
  return { address, errors };
}
