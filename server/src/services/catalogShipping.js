import ApiError from "../utils/apiError.js";

export const KG_PER_UNIT = Object.freeze({ kg: 1, g: 0.001, lb: 0.45359237, oz: 0.028349523125 });
export const PARCEL_LIMITS = Object.freeze({ weightKg: 10, dimensionCm: 1000, lines: 40 });
const axes = ["length", "width", "height"];
const positive = (value) => Number.isFinite(value) && value > 0;

export function packedWeightKg(weight) {
  if (!positive(weight?.value) || !Object.hasOwn(KG_PER_UNIT, weight.unit)) return NaN;
  return weight.value * KG_PER_UNIT[weight.unit];
}

export function shippingReadiness(variant, product) {
  const weight = variant.weight?.value != null ? variant.weight : product?.shippingDefaults?.weight;
  const dimensions = axes.some((axis) => variant.dimensionsCm?.[axis] != null)
    ? variant.dimensionsCm
    : product?.shippingDefaults?.dimensionsCm;
  const weightKg = packedWeightKg(weight);
  const reasons = [];
  if (weight?.value == null) reasons.push("MISSING_WEIGHT");
  else if (!positive(weightKg) || weightKg > PARCEL_LIMITS.weightKg) reasons.push("INVALID_WEIGHT");
  if (!axes.some((axis) => dimensions?.[axis] != null)) reasons.push("MISSING_DIMENSIONS");
  else if (
    !axes.every(
      (axis) => positive(dimensions[axis]) && dimensions[axis] <= PARCEL_LIMITS.dimensionCm
    )
  ) {
    reasons.push("INVALID_DIMENSIONS");
  }
  return { ready: reasons.length === 0, reasons, weightKg, dimensions };
}

export function assertParcel(parcel, lines, { allowSamples = false } = {}) {
  const dimensions = [parcel?.lengthCm, parcel?.widthCm, parcel?.heightCm];
  if (
    !Number.isSafeInteger(lines) ||
    lines < 1 ||
    lines > PARCEL_LIMITS.lines ||
    !positive(parcel?.weightKg) ||
    !dimensions.every(positive) ||
    (!allowSamples && parcel?.sample)
  )
    throw new ApiError(
      422,
      "A parcel requires valid packed measurements and 1 to 40 product lines",
      "INVALID_PARCEL"
    );
  if (
    parcel.weightKg > PARCEL_LIMITS.weightKg ||
    Math.max(...dimensions) > PARCEL_LIMITS.dimensionCm
  ) {
    throw new ApiError(422, "Parcel exceeds supported rate limits", "PARCEL_LIMIT_EXCEEDED");
  }
}
