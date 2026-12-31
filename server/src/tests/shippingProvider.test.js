import { jest } from "@jest/globals";
import { assertShippable } from "../services/shipping.js";
import { shippingConfig } from "../config/shipping.js";
import { ithinkProvider } from "../providers/shipping/ithink.js";
import { assertParcel, packedWeightKg, shippingReadiness } from "../services/catalogShipping.js";

const credentials = {
  ITHINK_ACCESS_TOKEN: "fixture-token",
  ITHINK_SECRET_KEY: "fixture-secret",
  ITHINK_PICKUP_ADDRESS_ID: "12",
  ITHINK_RETURN_ADDRESS_ID: "14",
};
const settings = shippingConfig({ SHIPPING_MODE: "staging", ...credentials });
const provider = ithinkProvider(settings);
const stub = (body) =>
  jest.spyOn(global, "fetch").mockResolvedValue({ ok: true, json: async () => body });
afterEach(() => jest.restoreAllMocks());

it("converts packed weight, applies shared dimensions and rejects invalid overrides and over-limit parcels", () => {
  const product = {
    shippingDefaults: {
      weight: { value: 250, unit: "g" },
      dimensionsCm: { length: 20, width: 12, height: 4 },
    },
  };
  expect(shippingReadiness({}, product)).toMatchObject({ ready: true, weightKg: 0.25 });
  expect(packedWeightKg({ value: 1, unit: "lb" })).toBeCloseTo(0.45359237);
  expect(packedWeightKg({ value: 16, unit: "oz" })).toBeCloseTo(0.45359237);
  expect(
    shippingReadiness({ weight: { value: 0, unit: "kg" }, dimensionsCm: { length: 5 } }, product)
  ).toMatchObject({
    ready: false,
    reasons: ["INVALID_WEIGHT", "INVALID_DIMENSIONS"],
  });
  const parcel = { lengthCm: 10, widthCm: 10, heightCm: 5, weightKg: 10 };
  expect(() => assertParcel(parcel, 40)).not.toThrow();
  expect(() => assertParcel(parcel, 41)).toThrow(/40 product lines/);
  expect(() => assertParcel({ ...parcel, weightKg: 10.001 }, 1)).toThrow(/rate limits/);
  expect(() => assertParcel({ ...parcel, sample: true }, 1)).toThrow(/valid packed measurements/);
});

it("uses AWB-keyed NDR acknowledgements and the documented per-shipment fields", async () => {
  const call = stub({
    status: "success",
    status_code: 200,
    data: { AWB1: { status: "success" } },
  });
  const date = new Date(Date.now() + 86400_000).toISOString().slice(0, 10);
  await expect(
    provider.requestReattempt(
      { awb: "AWB1" },
      {
        reattemptDate: date,
        reattemptTime: "12:30:00",
        phone: "9876500111",
        address: "42 Market Road",
        addressType: "work",
      }
    )
  ).resolves.toMatchObject({ accepted: true });
  expect(call.mock.calls[0][0]).toBe(settings.base + "/ndr/add-reattempt-rto.json");
  expect(JSON.parse(call.mock.calls[0][1].body).data).toMatchObject({
    access_token: credentials.ITHINK_ACCESS_TOKEN,
    shipments: [
      {
        awb_numbers: "AWB1",
        ndr_action: "1",
        reattempt_date: date,
        reattempt_time: "12:30:00",
        reattempt_mobile_number: "9876500111",
        reattempt_address_type: "2",
      },
    ],
  });
  await provider.requestRto({ awb: "AWB1" }, { reason: "Customer refused delivery" });
  expect(JSON.parse(call.mock.calls[1][1].body).data.shipments).toEqual([
    {
      awb_numbers: "AWB1",
      ndr_action: "2",
      rto_remark: "Customer refused delivery",
    },
  ]);
  await expect(
    provider.requestRto({ awb: "AWB2" }, { reason: "Customer refused delivery" })
  ).rejects.toMatchObject({ statusCode: 502 });
});

it("distinguishes a specific AWB rejection from an ambiguous carrier response", async () => {
  stub({
    status: "success",
    status_code: 200,
    data: { AWB1: { status: "failed" } },
  });
  const shipment = { awb: "AWB1" };
  const input = { reason: "Customer refused delivery" };
  await expect(provider.requestRto(shipment, input)).rejects.toMatchObject({
    code: "NDR_REJECTED",
  });
  await expect(provider.requestRto({ awb: "OTHER" }, input)).rejects.toMatchObject({
    code: "SHIPPING_RESPONSE",
  });
});

it("keeps a failed scan reason when the last scan has a blank reason", async () => {
  stub({
    status: "success",
    status_code: 200,
    data: {
      AWB1: {
        message: "success",
        current_status: "Undelivered",
        awb_no: "AWB1",
        ofd_count: "2",
        scan_details: [
          {
            status: "Undelivered",
            scan_date_time: "2026-01-01 13:14:16",
            status_reason: "Incorrect address",
          },
        ],
        last_scan_details: {
          status: "Undelivered",
          status_date_time: "2026-01-01 13:14:16",
          reason: "  ",
        },
      },
    },
  });
  const result = await provider.trackShipment({ awb: "AWB1" });
  expect(result.history).toHaveLength(1);
  expect(result.history[0]).toMatchObject({
    reason: "Incorrect address",
    attempt: 2,
  });
});

it("requires staging remittance detail opt-in and preserves zero, unknown and signed amounts", async () => {
  const date = new Date().toISOString().slice(0, 10);
  const call = stub({
    status: "success",
    status_code: 200,
    data: [
      {
        remittance_id: "00001",
        cod_generated: "0.00",
        cod_remitted: "010.91",
        bill_adjusted: "-1.05",
      },
    ],
  });
  await expect(provider.getRemittanceDetails(date)).rejects.toMatchObject({
    statusCode: 503,
  });
  expect(call).not.toHaveBeenCalled();
  expect(await provider.getRemittances(date)).toMatchObject([
    {
      remittanceId: "00001",
      codGeneratedPaise: 0,
      codRemittedPaise: 1091,
      billAdjustedPaise: -105,
      walletAmountPaise: null,
    },
  ]);
  const path = settings.base + "/remittance/get_details.json";
  expect(() =>
    shippingConfig({
      ...credentials,
      SHIPPING_MODE: "staging",
      ITHINK_STAGING_REMITTANCE_DETAILS_URL:
        "https://my.ithinklogistics.com/api_v3/remittance/get_details.json",
    })
  ).toThrow("staging remittance details URL");
  const staging = ithinkProvider({ ...settings, remittanceDetailsUrl: path });
  call.mockResolvedValue({
    ok: true,
    json: async () => ({
      status: "success",
      status_code: 200,
      data: [
        {
          airway_bill_no: "AWB-01",
          order_no: "#01",
          price: "1.01",
          delivered_date: "2026-01-01 13:14:16",
        },
      ],
    }),
  });
  expect(await staging.getRemittanceDetails(date)).toEqual([
    {
      awb: "AWB-01",
      orderReference: "#01",
      amountPaise: 101,
      deliveredAt: "2026-01-01T07:44:16.000Z",
    },
  ]);
  expect(call.mock.calls[1][0]).toBe(path);
  expect(JSON.parse(call.mock.calls[1][1].body).data.remittance_date).toBe(date);
});

it("validates environment isolation and credentials at startup", () => {
  expect(shippingConfig({}).mode).toBe("mock");
  expect(() => shippingConfig({ SHIPPING_MODE: "staging" })).toThrow("ITHINK_ACCESS_TOKEN");
  for (const env of ["development", "test"])
    expect(() =>
      shippingConfig({
        SHIPPING_MODE: "production",
        NODE_ENV: env,
        ...credentials,
      })
    ).toThrow("production");
  expect(() =>
    shippingConfig({
      SHIPPING_MODE: "staging",
      ITHINK_STAGING_BASE_URL: "https://my.ithinklogistics.com/api_v3",
      ...credentials,
    })
  ).toThrow("base URL");
});
it("normalizes documented pincode flags without returning provider payloads", async () => {
  const call = stub({
    status_code: 200,
    status: "success",
    data: { 400001: { first: { prepaid: "Y", cod: "N" } } },
  });
  expect(await provider.checkServiceability("400001")).toMatchObject({ prepaid: true, cod: false });
  const [url, req] = call.mock.calls[0];
  expect(url).toBe(settings.base + "/pincode/check.json");
  expect(req.method).toBe("POST");
  expect(JSON.parse(req.body).data.access_token).toBe(settings.accessToken);
});
it("handles application-level errors without passing through upstream text", async () => {
  stub({ status: "error", status_code: 200, message: "private provider message" });
  await expect(provider.getWarehouses()).rejects.toMatchObject({
    statusCode: 502,
    message: "Unexpected shipping provider response",
  });
});
it("retains unmapped statuses and distinguishes return delivery", async () => {
  const row = {
    message: "success",
    awb_no: "123",
    current_status: "Future Status",
    scan_details: [{ status: "RTO Delivered", scan_date_time: "2026-01-01 08:00:00" }],
  };
  stub({ status_code: 200, data: { 123: row } });
  expect(await provider.trackShipment({ awb: "123" })).toMatchObject({
    status: "unknown",
    providerStatus: "Future Status",
    history: [{ status: "rto_delivered" }],
  });
});
it("rejects off-site labels and ambiguous item-level cancellation", async () => {
  const fetch = stub({
    status: "success",
    status_code: 200,
    file_name: "https://elsewhere.example/uploads/shipping/label.pdf",
  });
  await expect(provider.getShippingLabel({ awb: "123" })).rejects.toMatchObject({
    statusCode: 502,
  });
  fetch.mockResolvedValue({
    ok: true,
    json: async () => ({
      status: "success",
      status_code: 200,
      data: { 1: { status: "Error" } },
    }),
  });
  await expect(provider.cancelShipment({ awb: "123" })).rejects.toMatchObject({
    statusCode: 502,
  });
});
it("sends collectable rupees and parcel units and rejects a missing AWB", async () => {
  const call = stub({ status: "success", status_code: 200, data: { 1: { status: "Success" } } });
  const order = {
    orderNumber: "local-1",
    createdAt: new Date(),
    payment: { method: "cod" },
    items: [{ name: "Shirt", quantity: 2, unitPrice: 240 }],
    total: 530,
    shipping: 50,
    shippingAddress: {
      phone: "+91 (99990) 00000",
      fullName: "Recipient",
      line1: "Example",
      line2: "Flat 8",
      city: "Mumbai",
      state: "Maharashtra",
      country: "IN",
      postalCode: "400001",
    },
  };
  await expect(
    provider.createShipment({
      order,
      parcel: { weightKg: 0.5, lengthCm: 10, widthCm: 8, heightCm: 4 },
      option: { courier: "Delhivery", service: "surface" },
    })
  ).rejects.toMatchObject({ statusCode: 502 });
  const body = JSON.parse(call.mock.calls[0][1].body);
  expect(body.data.pickup_address_id).toBe("12");
  expect(body.data.shipments[0]).toMatchObject({
    name: "Recipient",
    add: "Example",
    add2: "Flat 8",
    pin: "400001",
    city: "Mumbai",
    state: "Maharashtra",
    country: "India",
    phone: "9999000000",
    is_billing_same_as_shipping: "yes",
    billing_name: "Recipient",
    billing_add: "Example",
    billing_add2: "Flat 8",
    billing_pin: "400001",
    billing_city: "Mumbai",
    billing_state: "Maharashtra",
    billing_country: "India",
    billing_phone: "9999000000",
    return_address_id: "14",
    cod_amount: 530,
    shipping_charges: 50,
    total_amount: 530,
    weight: 0.5,
    shipment_height: 4,
    products: [{ product_price: 240, product_quantity: 2 }],
  });
});

it("requires live payment provenance for production prepaid fulfillment", () => {
  const order = {
    orderStatus: "placed",
    stockDeducted: true,
    shippingMode: "production",
    payment: {
      method: "razorpay",
      status: "paid",
      razorpayPaymentId: "paid-reference",
      paidAt: new Date(),
    },
    shippingAddress: {
      country: "India",
      fullName: "Recipient",
      phone: "9876500123",
      postalCode: "400001",
      city: "Mumbai",
      line1: "Example",
    },
  };
  for (const gatewayMode of [undefined, "test"]) {
    order.payment.gatewayMode = gatewayMode;
    expect(() => assertShippable(order, "production")).toThrow("captured payment");
  }
  order.payment.gatewayMode = "live";
  expect(() => assertShippable(order, "production")).not.toThrow();
  order.shippingMode = "mock";
  expect(() => assertShippable(order, "production")).toThrow("environment mismatch");
});

it("rates the configured pickup location and filters couriers by payment method", async () => {
  const success = (data) => ({
    ok: true,
    json: async () => ({ status: "success", status_code: 200, data }),
  });
  const call = jest
    .spyOn(global, "fetch")
    .mockResolvedValueOnce(
      success([
        {
          id: "12",
          company_name: "Warehouse",
          pincode: "400001",
          status: "approved",
        },
      ])
    )
    .mockResolvedValueOnce(
      success([
        {
          logistic_name: "Delhivery",
          prepaid: "Y",
          cod: "Y",
          pickup: "Y",
          rate: "32.46",
          delivery_tat: "2",
        },
        { logistic_name: "Other", cod: "N", pickup: "Y", rate: 1 },
      ])
    );
  const result = await provider.getShippingRates({
    pincode: "560001",
    method: "cod",
    mrp: 260,
    parcel: { weightKg: 0.75, lengthCm: 16, widthCm: 8, heightCm: 6 },
  });
  expect(result).toEqual([
    { courier: "Delhivery", service: "", chargePaise: 3246, estimatedDelivery: "2" },
  ]);
  expect(JSON.parse(call.mock.calls[1][1].body).data).toMatchObject({
    from_pincode: "400001",
    to_pincode: "560001",
    shipping_weight_kg: 0.75,
    payment_method: "COD",
    product_mrp: 260,
  });
});
it("normalizes documented label links and leaves accepted cancellation pending tracking", async () => {
  const call = stub({
    status: "success",
    status_code: 200,
    file_name: "http://pre-alpha.ithinklogistics.com/uploads/shipping/abc.pdf",
  });
  expect(await provider.getShippingLabel({ awb: "123" })).toMatchObject({
    contentType: "application/pdf",
    url: "https://pre-alpha.ithinklogistics.com/uploads/shipping/abc.pdf",
  });
  call.mockResolvedValue({
    ok: true,
    json: async () => ({
      status: "success",
      status_code: 200,
      data: { 1: { status: "Success", refnum: "ORD-1" } },
    }),
  });
  expect(await provider.cancelShipment({ awb: "123", providerReference: "ORD-1" })).toEqual({
    confirmed: false,
  });
});

it.each(["invoice", "manifest"])(
  "confirms ownership before requesting carrier %s",
  async (kind) => {
    const shipment = { awb: "123", createdAt: new Date("2026-01-01") },
      order = { orderNumber: "ABC" };
    const result = (data) => ({ status_code: 200, status: "success", data });
    const call = stub(result({ 123: { order: "OTHER", awb_no: "123" } }));
    await expect(provider.getDocument(kind, shipment, order)).rejects.toMatchObject({
      statusCode: 409,
    });
    expect(call).toHaveBeenCalledTimes(1);
    call
      .mockResolvedValueOnce({
        ok: true,
        json: async () => result({ 123: { order: "ABC", awb_no: "123" } }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          ...result({}),
          file_name: "https://pre-alpha.ithinklogistics.com/uploads/shipping/document.pdf",
        }),
      });
    expect((await provider.getDocument(kind, shipment, order)).contentType).toBe("application/pdf");
    const [url, options] = call.mock.calls.at(-1);
    expect(url).toBe(settings.base + "/shipping/" + kind + ".json");
    expect(JSON.parse(options.body).data.awb_numbers).toBe("123");
  }
);
it("recovers only an unambiguous AWB for the original order number", async () => {
  const row = { order: "ORD-A", awb_no: "A123" };
  const response = (data) => ({ status: "success", status_code: 200, data });
  const call = stub(response({ A123: row }));
  const shipment = { createdAt: new Date("2026-01-01") },
    order = { orderNumber: "ORD-A" };
  expect((await provider.getDetails(shipment, order)).awb).toBe("A123");
  expect(JSON.parse(call.mock.calls[0][1].body).data).toMatchObject({
    order_no: "ORD-A",
    start_date: "2026-01-01",
  });
  call.mockResolvedValue({
    ok: true,
    json: async () => response([row, { ...row, awb_no: "A124" }]),
  });
  await expect(provider.getDetails(shipment, order)).rejects.toMatchObject({ statusCode: 409 });
});
