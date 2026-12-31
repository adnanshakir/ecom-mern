import { randomUUID } from "node:crypto";
import ApiError from "../../utils/apiError.js";
import { config } from "../../config/config.js";
import { mockRemittances, mockRemittanceDetails } from "./mockRemittance.js";
import { assertDomesticAddress } from "../../utils/shippingAddress.js";

const pickup = {
  id: "mock-pickup",
  name: "Mock Mumbai warehouse",
  address: "42 Market Road, Fort",
  city: "Mumbai",
  state: "Maharashtra",
  pincode: "400001",
  status: "approved",
};

export function simulateFault(fault) {
  if (fault === "failure") throw new ApiError(502, "Simulated provider rejection", "MOCK_REJECTED");
  if (fault === "timeout")
    throw new ApiError(504, "Simulated provider timeout", "SHIPPING_TIMEOUT");
}

export const mockProvider = {
  getRemittances: mockRemittances,
  getRemittanceDetails: mockRemittanceDetails,
  async checkServiceability(pincode) {
    const prepaid = pincode !== "999999";
    return {
      pincode,
      serviceable: prepaid,
      prepaid,
      cod: prepaid && pincode !== "888888",
      estimatedDelivery: prepaid ? "3-5 days" : null,
    };
  },
  async getShippingRates({ parcel, method }) {
    const base =
      config.shippingFeePaise +
      Math.max(0, Math.ceil(parcel.weightKg) - 1) * config.shipping.mockExtraKg;
    const codFeePaise = method === "cod" ? config.shipping.mockCodFee : 0;
    return [
      {
        courier: "Mock Surface",
        service: "surface",
        chargePaise: base + codFeePaise,
        codFeePaise,
        estimatedDelivery: "3-5 days",
      },
      {
        courier: "Mock Express",
        service: "air",
        chargePaise: base + config.shipping.mockExpressPremium + codFeePaise,
        codFeePaise,
        estimatedDelivery: "1-2 days",
      },
    ];
  },
  async createShipment({
    order,
    option,
    fault,
    bookingReference = order.orderNumber,
    replacement = false,
  }) {
    simulateFault(fault);
    return {
      awb: replacement ? "FWD-" + bookingReference : "MOCK" + randomUUID().replaceAll("-", ""),
      courier: option.courier,
      providerReference: bookingReference,
    };
  },
  async getReverseRates({ address, parcel }) {
    assertDomesticAddress(address);
    const availability = await this.checkServiceability(address.postalCode);
    if (!availability.prepaid)
      throw new ApiError(422, "Reverse pickup is unavailable at this pincode");
    return this.getShippingRates({ parcel, method: "prepaid" });
  },
  async scheduleReversePickup({ reference, address, parcel, attempt, fault }) {
    simulateFault(fault);
    const [option] = await this.getReverseRates({ address, parcel });
    return {
      awb: `REV-${reference}-${attempt}`,
      courier: option.courier,
      chargePaise: option.chargePaise,
      paymentMode: "prepaid",
      codAmountPaise: 0,
      attempt,
      status: "pickup_scheduled",
    };
  },
  async trackShipment(shipment) {
    simulateFault(shipment.mockFault);
    return {
      status: shipment.status,
      providerStatus: shipment.providerStatus,
      history: [],
      estimatedDelivery: shipment.estimatedDelivery,
    };
  },
  async cancelShipment(shipment) {
    simulateFault(shipment.mockFault);
    return { confirmed: shipment.mockCancelOutcome !== "pending" };
  },
  async requestReattempt(shipment) {
    simulateFault(shipment.mockNdrFault);
    return { accepted: true, acknowledgement: "Mock reattempt accepted" };
  },
  async requestRto(shipment) {
    simulateFault(shipment.mockNdrFault);
    return { accepted: true, acknowledgement: "Mock return accepted" };
  },
  async getDetails(s, order) {
    simulateFault(s.mockFault);
    if (!s.awb) throw new ApiError(409, "Mock booking has no assigned AWB");
    return { awb: s.awb, orderNumber: order.orderNumber, courier: s.courier };
  },
  async getDocument(kind, s, order) {
    await this.getDetails(s, order);
    return {
      contentType: "text/plain",
      content: [
        "MOCK SAMPLE " + kind.toUpperCase(),
        order.orderNumber,
        "AWB " + s.awb,
        "Total INR " + order.total,
      ].join("\n"),
    };
  },
  async getShippingLabel(shipment) {
    simulateFault(shipment.mockFault);
    return {
      contentType: "text/plain",
      content: "MOCK SHIPPING LABEL\nAWB " + shipment.awb + "\n" + shipment.courier,
    };
  },
  async getWarehouses() {
    return [pickup];
  },
  async getPickupLocation() {
    return pickup;
  },
};
