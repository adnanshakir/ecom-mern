import { randomUUID } from "node:crypto";
import ApiError from "../../utils/apiError.js";
import { config } from "../../config/config.js";

export const lifecycle = [
  "created",
  "pickup_scheduled",
  "picked_up",
  "in_transit",
  "out_for_delivery",
  "delivered",
];

export function simulateFault(fault) {
  if (fault === "failure") throw new ApiError(502, "Simulated provider rejection", "MOCK_REJECTED");
  if (fault === "timeout")
    throw new ApiError(504, "Simulated provider timeout", "SHIPPING_TIMEOUT");
}

export const mockProvider = {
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
      Math.max(0, Math.ceil(parcel.weightKg) - 1) * 2500 +
      (method === "cod" ? 3000 : 0);
    return [
      {
        courier: "Mock Surface",
        service: "surface",
        chargePaise: base,
        estimatedDelivery: "3-5 days",
      },
      {
        courier: "Mock Express",
        service: "air",
        chargePaise: base + 5000,
        estimatedDelivery: "1-2 days",
      },
    ];
  },
  async createShipment({ order, option, fault }) {
    simulateFault(fault);
    return {
      awb: "MOCK" + randomUUID().replaceAll("-", ""),
      courier: option.courier,
      providerReference: order.orderNumber,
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
    return { confirmed: true };
  },
  async getShippingLabel(shipment) {
    simulateFault(shipment.mockFault);
    return {
      contentType: "text/plain",
      content: "MOCK SHIPPING LABEL\nAWB " + shipment.awb + "\n" + shipment.courier,
    };
  },
  async getWarehouses() {
    return [
      { id: "mock-pickup", name: "Mock Mumbai warehouse", pincode: "400001", status: "approved" },
    ];
  },
};
