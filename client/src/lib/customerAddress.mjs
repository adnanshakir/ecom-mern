export function mobileDigits(value) {
  if (typeof value !== "string") return "";
  const trimmed = value.trim();
  if (trimmed.length > 25 || !/^(?:\+91[ -]*)?[6-9][0-9 -]*$/.test(trimmed)) return "";
  const digits = trimmed.replace(/^\+91/, "").replace(/[ -]/g, "");
  return /^[6-9]\d{9}$/.test(digits) ? digits : "";
}

function addressState(value, states) {
  const key = (value || "").trim().replace(/ +/g, " ").toLowerCase();
  return Object.hasOwn(states, key) ? states[key] : "";
}

export function numericAddressInput(field, input) {
  const value = input.trim();
  if (field === "postalCode") return /^\d{0,6}$/.test(value) ? value : null;
  if (/^\d{0,10}$/.test(value)) return value;
  return mobileDigits(value) || null;
}

export function addressDraft(user, address) {
  const country = address?.country?.trim().toLowerCase();
  return {
    fullName: user?.name || "",
    line1: "",
    line2: "",
    city: "",
    state: "",
    postalCode: "",
    ...address,
    country: country === "in" ? "IN" : (country === "india" ? "India" : (address?.country || "India")),
    state: addressState(address?.state, user?.addressStates ?? {}) || address?.state || "",
    phone: mobileDigits(address ? address.phone : user?.phoneNumber),
    type: address?.type || (/^(work|office)$/i.test(address?.label || "") ? "work" : "home"),
  };
}

export function addressLabel(address) {
  return address.label || (address.type === "work" ? "Work" : "Home");
}

export function validPersonName(name) {
  const value = name.trim();
  return value.length <= 120 && /\p{L}/u.test(value) && /^[\p{L}\p{M} .’'-]+$/u.test(value);
}

export function validateAddress(draft, states = {}) {
  const errors = {};
  const address = { ...draft };
  for (const key of ["fullName", "line1", "line2", "city", "state", "postalCode", "phone"])
    address[key] = address[key]?.trim() || "";

  if (!validPersonName(address.fullName)) errors.fullName = "Enter a valid full name";
  if (!mobileDigits(address.phone)) errors.phone = "Enter a valid 10-digit Indian mobile number";
  if (!/^[1-9]\d{5}$/.test(address.postalCode))
    errors.postalCode = "Enter a six-digit pincode starting with 1–9";
  if (
    !/\p{L}/u.test(address.city) ||
    !/^[\p{L}\p{M} .’'\-–]+$/u.test(address.city) ||
    address.city.length > 100
  )
    errors.city = "Enter a valid city";
  address.state = addressState(draft.state, states);
  if (!address.state) errors.state = "Select an Indian state or union territory";
  for (const key of ["line1", "line2"]) {
    const value = address[key];
    if (
      value.length > 250 ||
      /[\p{Cc}\p{Cf}]/u.test(draft[key] ?? "") ||
      ((key === "line1" || value) && !/[\p{L}\p{N}]/u.test(value))
    )
      errors[key] = "Enter a valid address";
  }
  if (!["home", "work"].includes(address.type)) errors.type = "Choose Home or Work";
  address.phone = "+91" + mobileDigits(address.phone);
  return { address, errors };
}
