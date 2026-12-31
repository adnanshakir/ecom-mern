import ApiError from "../../utils/apiError.js";
import { normalizeShippingAddress } from "../../utils/shippingAddress.js";
import { carrierTimestamp } from "../../utils/shippingDates.js";
import { remittanceSummary, remittanceDetail } from "./remittance.js";

function addressFields(address) {
  const { fullName, line1, line2, postalCode, city, state, country, phone } =
    normalizeShippingAddress(address);
  const localPhone = phone.slice(3);
  return {
    name: fullName,
    add: line1,
    add2: line2,
    pin: postalCode,
    city,
    state,
    country,
    phone: localPhone,
    is_billing_same_as_shipping: "yes",
    billing_name: fullName,
    billing_add: line1,
    billing_add2: line2,
    billing_pin: postalCode,
    billing_city: city,
    billing_state: state,
    billing_country: country,
    billing_phone: localPhone,
  };
}

// Pure request builders for reverse compatibility checks. Activation needs a verified
// warehouse mapping and an explicit booking weight unit for the carrier account.
export function ithinkReverseRateRequest({ customer, warehouse, parcel, mrp }) {
  const { postalCode } = normalizeShippingAddress(customer);
  if (!/^[1-9]\d{5}$/.test(warehouse?.pincode))
    throw new ApiError(422, "A reverse destination warehouse pincode is required");
  return {
    from_pincode: postalCode,
    to_pincode: warehouse.pincode,
    shipping_length_cms: parcel.lengthCm,
    shipping_width_cms: parcel.widthCm,
    shipping_height_cms: parcel.heightCm,
    shipping_weight_kg: parcel.weightKg,
    product_mrp: mrp,
    order_type: "reverse",
    payment_method: "Prepaid",
  };
}

export function ithinkReverseBookingRequest({
  customer,
  parcel,
  item,
  quantity,
  reference,
  createdAt,
  courier,
  service,
  pickupWarehouseId,
  returnWarehouseId,
  weightUnit,
}) {
  if (!["delhivery", "bluedart", "xpressbees"].includes(courier))
    throw new ApiError(422, "Courier is unavailable for iThink reverse shipments");
  if (service && courier !== "xpressbees" && !["air", "surface"].includes(service))
    throw new ApiError(422, "Unsupported iThink service type");
  if (
    !["kg", "g"].includes(weightUnit) ||
    ![pickupWarehouseId, returnWarehouseId].every((id) => /^[1-9]\d*$/.test(id))
  )
    throw new ApiError(
      422,
      "Verified reverse warehouse mapping and booking weight unit are required"
    );
  const shipment = {
    ...addressFields(customer),
    order: reference,
    order_date: createdAt.toISOString().slice(0, 10).split("-").reverse().join("-"),
    total_amount: item.unitPrice * quantity,
    products: [
      {
        product_name: item.name,
        product_sku: item.sku,
        product_quantity: quantity,
        product_price: item.unitPrice,
      },
    ],
    shipment_length: parcel.lengthCm,
    shipment_width: parcel.widthCm,
    shipment_height: parcel.heightCm,
    weight: weightUnit === "kg" ? parcel.weightKg : Math.round(parcel.weightKg * 1000),
    payment_mode: "Prepaid",
    cod_amount: 0,
    return_address_id: returnWarehouseId,
  };
  return {
    shipments: [shipment],
    order_type: "reverse",
    pickup_address_id: pickupWarehouseId,
    logistics: courier,
    ...(service && { s_type: service }),
  };
}

const invalid = () =>
  new ApiError(502, "Unexpected shipping provider response", "SHIPPING_RESPONSE");
const rows = (data) => {
  if (!data || typeof data !== "object") throw invalid();
  return Object.values(data);
};
function remittanceRows(data, normalizeRow) {
  if (
    !Array.isArray(data) ||
    data.some((row) => !row || typeof row !== "object" || Array.isArray(row))
  )
    throw invalid();
  return data.map(normalizeRow);
}
const statusMap = new Map(
  Object.entries({
    manifested: "created",
    created: "created",
    "pickup scheduled": "pickup_scheduled",
    failed: "failed",
    "rto initiated": "rto_initiated",
    "picked up": "picked_up",
    "in transit": "in_transit",
    "reached at destination": "in_transit",
    "out for delivery": "out_for_delivery",
    undelivered: "delivery_failed",
    delivered: "delivered",
    cancelled: "cancelled",
    "rto pending": "rto_initiated",
    "rto processing": "rto_initiated",
    "rto in transit": "rto_in_transit",
    "reached at origin": "rto_in_transit",
    "rto out for delivery": "rto_in_transit",
    "rto undelivered": "rto_in_transit",
    "rto delivered": "rto_delivered",
  })
);
const normalize = (value) => statusMap.get(String(value).toLowerCase()) ?? "unknown";

export function ithinkProvider(settings) {
  let pickup,
    pickupExpiresAt = 0,
    pickupRequest;
  async function post(path, fields, endpoint) {
    const base =
      path === "order/track" && settings.mode === "production"
        ? "https://api.ithinklogistics.com/api_v3"
        : settings.base;
    const signal = AbortSignal.timeout(settings.timeoutMs);
    try {
      const response = await fetch(endpoint || base + "/" + path + ".json", {
        method: "POST",
        redirect: "error",
        signal,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          data: { ...fields, access_token: settings.accessToken, secret_key: settings.secretKey },
        }),
      });
      if (!response.ok) throw invalid();
      const body = await response.json();
      if (
        Number(body?.status_code) !== 200 ||
        ((body.status || path !== "order/track") && String(body.status).toLowerCase() !== "success")
      )
        throw invalid();
      return body;
    } catch (error) {
      if (signal.aborted)
        throw new ApiError(504, "Shipping provider timed out", "SHIPPING_TIMEOUT");
      if (error instanceof ApiError) throw error;
      throw invalid();
    }
  }
  async function ndrAction(awb, fields) {
    const { data } = await post("ndr/add-reattempt-rto", {
      shipments: [{ awb_numbers: awb, ...fields }],
    });
    const row = data?.[awb];
    const status = typeof row?.status === "string" && row.status.toLowerCase();
    if (["failed", "failure", "rejected"].includes(status))
      throw new ApiError(502, "Carrier rejected the NDR instruction", "NDR_REJECTED");
    if (status !== "success") throw invalid();
    return {
      accepted: true,
      acknowledgement: "Carrier acknowledged the action",
    };
  }
  function pdfLink(file) {
    if (typeof file !== "string" || !URL.canParse(file))
      throw new ApiError(409, "Shipping label unavailable");
    const url = new URL(file);
    if (
      !["https:", "http:"].includes(url.protocol) ||
      url.host !== new URL(settings.base).host ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      !/^\/uploads\/shipping\/[\w-]+\.pdf$/.test(url.pathname)
    )
      throw invalid();
    url.protocol = "https:";
    return { contentType: "application/pdf", url: url.href };
  }
  return {
    async checkServiceability(pincode) {
      const { data } = await post("pincode/check", { pincode });
      rows(data);
      const services = rows(data[pincode] ?? {});
      const prepaid = services.some((s) => s?.prepaid === "Y"),
        cod = services.some((s) => s?.cod === "Y");
      return { pincode, serviceable: prepaid || cod, prepaid, cod, estimatedDelivery: null };
    },
    async getWarehouses() {
      const { data } = await post("warehouse/get", {});
      return rows(data).map((w) => ({
        id: String(w.id),
        name: w.company_name,
        pincode: String(w.pincode),
        status: w.status,
        address: [w.address ?? w.address1 ?? w.address_1, w.address2 ?? w.address_2]
          .filter((part) => typeof part === "string" && part.trim())
          .join(", "),
        city: w.city,
        state: w.state,
        contactName: w.contact_person ?? w.contact_name,
        phone: w.mobile ?? w.phone,
        email: w.email,
      }));
    },
    async getPickupLocation({ cachedOnly = false } = {}) {
      if (Date.now() < pickupExpiresAt || cachedOnly) return pickup;
      pickupRequest ??= this.getWarehouses()
        .then((warehouses) => {
          pickup = warehouses.find((w) => w.id === settings.pickupId && w.status === "approved");
          pickupExpiresAt = Date.now() + 15 * 60_000;
          return pickup;
        })
        .catch((error) => {
          pickupExpiresAt = Date.now() + 60_000;
          if (pickup) return pickup;
          throw error;
        })
        .finally(() => {
          pickupRequest = undefined;
        });
      return pickupRequest;
    },
    async getShippingRates({ parcel, pincode, method, mrp }) {
      const warehouse = await this.getPickupLocation();
      if (!/^[1-9]\d{5}$/.test(warehouse?.pincode))
        throw new ApiError(503, "Configured pickup warehouse is unavailable");
      const body = await post("rate/check", {
        from_pincode: warehouse.pincode,
        to_pincode: pincode,
        shipping_length_cms: parcel.lengthCm,
        shipping_width_cms: parcel.widthCm,
        shipping_height_cms: parcel.heightCm,
        shipping_weight_kg: parcel.weightKg,
        order_type: "forward",
        payment_method: method === "cod" ? "COD" : "Prepaid",
        product_mrp: mrp,
      });
      return rows(body.data)
        .filter((r) => r[method] === "Y" && r.pickup === "Y")
        .map((r) => {
          const chargePaise = Math.round(Number(r.rate) * 100);
          if (
            !r.logistic_name ||
            !/^\d+(\.\d+)?$/.test(String(r.rate)) ||
            !Number.isSafeInteger(chargePaise)
          )
            throw invalid();
          return {
            courier: r.logistic_name,
            service: r.logistic_service_type || "",
            chargePaise,
            estimatedDelivery: r.delivery_tat || body.expected_delivery_date || null,
          };
        });
    },
    async createShipment({ order, parcel, option, bookingReference = order.orderNumber }) {
      const cod = order.payment.method === "cod";
      const shipment = {
        order: bookingReference,
        order_date: order.createdAt.toISOString().slice(0, 10).split("-").reverse().join("-"),
        total_amount: order.total,
        ...addressFields(order.shippingAddress),
        products: order.items.map((i) => ({
          product_name: i.name,
          product_quantity: i.quantity,
          product_price: i.unitPrice,
          product_sku: i.sku,
          product_hsn_code: i.hsnCode,
          product_tax_rate: i.gstRate ?? undefined,
          product_img_url: i.image || undefined,
        })),
        shipment_length: parcel.lengthCm,
        shipment_width: parcel.widthCm,
        shipment_height: parcel.heightCm,
        weight: parcel.weightKg,
        shipping_charges: order.shipping,
        total_discount: order.discount,
        payment_mode: cod ? "COD" : "Prepaid",
        cod_amount: cod ? order.total : 0,
        return_address_id: settings.returnId,
      };
      const { data } = await post("order/add", {
        shipments: [shipment],
        pickup_address_id: settings.pickupId,
        order_type: "forward",
        logistics: option.courier.toLowerCase(),
        s_type: option.service,
      });
      const result = data?.["1"];
      if (result?.refnum && result.refnum !== bookingReference) throw invalid();
      if (
        String(result?.status).toLowerCase() !== "success" ||
        !/^[a-z\d-]{1,80}$/i.test(String(result?.waybill ?? ""))
      )
        throw invalid();
      return {
        awb: String(result.waybill),
        courier: result.logistic_name || option.courier,
        providerReference: result.refnum,
      };
    },
    async trackShipment({ awb }) {
      const { data } = await post("order/track", { awb_number_list: awb });
      const row = data?.[awb];
      if (row?.message !== "success" || !row.current_status || String(row.awb_no) !== awb)
        throw invalid();
      const lastScan = row.last_scan_details;
      const attempt = Number(row.ofd_count);
      const history = (row.scan_details ?? []).map((s) => ({
        status: normalize(s.status),
        providerStatus: s.status,
        at: carrierTimestamp(s.scan_date_time) || s.scan_date_time,
        location: s.scan_location || "",
        ...(normalize(s.status) === "delivery_failed" && {
          reason: String(s.status_reason || s.remark || "").slice(0, 500),
        }),
      }));
      if (lastScan && normalize(lastScan.status) === "delivery_failed") {
        const at = carrierTimestamp(lastScan.status_date_time);
        const matched = history.find((s) => s.status === "delivery_failed" && s.at === at);
        const reason = lastScan.reason?.trim?.() || lastScan.remark?.trim?.();
        const fields = {
          ...(reason && { reason: reason.slice(0, 500) }),
          ...(Number.isSafeInteger(attempt) && attempt > 0 && { attempt }),
        };
        if (matched) Object.assign(matched, fields);
        else if (at)
          history.push({
            status: "delivery_failed",
            providerStatus: lastScan.status,
            at,
            location: lastScan.scan_location || "",
            reason: "Carrier reported an unsuccessful delivery",
            ...fields,
          });
      }
      return {
        orderReference: row.order_details?.order_number,
        courier: row.logistic,
        cancellationRejected: row.cancel_status === "Request Rejected",
        providerStatus: row.current_status,
        status: normalize(row.current_status),
        estimatedDelivery: row.expected_delivery_date,
        history,
      };
    },
    requestReattempt({ awb }, input) {
      return ndrAction(awb, {
        ndr_action: "1",
        reattempt_date: input.reattemptDate,
        reattempt_time: input.reattemptTime,
        reattempt_mobile_number: input.phone,
        reattempt_address: input.address,
        reattempt_address_type: input.addressType === "home" ? "1" : "2",
      });
    },
    requestRto({ awb }, input) {
      return ndrAction(awb, { ndr_action: "2", rto_remark: input.reason });
    },
    async getRemittances(date) {
      const { data } = await post("remittance/get", { remittance_date: date });
      return remittanceRows(data, remittanceSummary);
    },
    async getRemittanceDetails(date) {
      if (settings.mode === "staging" && !settings.remittanceDetailsUrl)
        throw new ApiError(503, "Staging remittance details endpoint is unconfigured");
      const { data } = await post(
        "remittance/get_details",
        { remittance_date: date },
        settings.remittanceDetailsUrl
      );
      return remittanceRows(data, remittanceDetail);
    },
    async cancelShipment({ awb, providerReference }) {
      const { data } = await post("order/cancel", { awb_numbers: awb });
      const row = data?.["1"];
      if (
        String(row?.status).toLowerCase() !== "success" ||
        (providerReference && row.refnum !== providerReference)
      )
        throw invalid();
      return { confirmed: false }; // Tracking distinguishes a cancellation request from final carrier cancellation.
    },
    async getDetails(shipment, order) {
      const day = (shipment.bookingRequestedAt || shipment.createdAt).toISOString().slice(0, 10);
      const bookingReference = shipment.bookingReference || order.orderNumber;
      const { data } = await post("order/get_details", {
        awb_number_list: shipment.awb || "",
        order_no: bookingReference,
        start_date: shipment.awb ? "" : day,
        end_date: shipment.awb ? "" : new Date().toISOString().slice(0, 10),
      });
      const matches = rows(data).filter(
        (row) =>
          String(row.order) === bookingReference &&
          (!shipment.awb || String(row.awb_no) === shipment.awb)
      );
      if (matches.length !== 1 || !/^[a-z\d-]{1,80}$/i.test(String(matches[0].awb_no ?? "")))
        throw new ApiError(409, "A unique carrier booking could not be confirmed");
      const row = matches[0];
      const billed = row.billed_total_charges;
      const billedCarrierCostPaise = /^\d+(\.\d+)?$/.test(String(billed))
        ? Math.round(Number(billed) * 100)
        : undefined;
      return {
        orderNumber: order.orderNumber,
        awb: String(row.awb_no),
        courier: row.logistic || shipment.courier || null,
        providerStatus: row.latest_courier_status,
        estimatedDelivery: row.expected_delivery_date,
        ...(Number.isSafeInteger(billedCarrierCostPaise) && { billedCarrierCostPaise }),
      };
    },
    async getDocument(kind, shipment, order) {
      await this.getDetails(shipment, order);
      const { file_name } = await post("shipping/" + kind, { awb_numbers: shipment.awb });
      return pdfLink(file_name);
    },
    async getShippingLabel({ awb }) {
      const { file_name: file } = await post("shipping/label", {
        awb_numbers: awb,
        page_size: "A4",
      });
      return pdfLink(file);
    },
  };
}
