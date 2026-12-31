export const returnTypes = {
  return: "Return item",
  replacement: "Replace item",
  exchange: "Exchange item",
};

export const returnReasons = {
  damaged: "Damaged",
  defective: "Defective",
  wrong_item: "Wrong item",
  missing_parts: "Missing parts",
  fit: "Size or fit",
  changed_mind: "Changed my mind",
  other: "Other",
};

export const returnStatus = (value) => (value || "").replaceAll("_", " ");
