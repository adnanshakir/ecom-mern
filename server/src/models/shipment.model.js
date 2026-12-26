import mongoose from "mongoose";

// The built-in unique _id index is the booking lock, even with autoIndex disabled.
const shipmentSchema = new mongoose.Schema(
  {
    _id: { type: mongoose.Schema.Types.ObjectId, ref: "Order" },
    mode: { type: String, required: true },
    provider: String,
    status: String,
    providerStatus: String,
    awb: String,
    courier: String,
    bookingReference: String,
    bookingRequestedAt: Date,
    providerReference: String,
    previousBookings: [mongoose.Schema.Types.Mixed],
    charges: Number,
    quotedCarrierCostPaise: Number,
    billedCarrierCostPaise: Number,
    customerChargePaise: Number,
    customerRefreshAfter: Date,
    package: mongoose.Schema.Types.Mixed,
    shippingAddress: mongoose.Schema.Types.Mixed,
    pickupId: String,
    pickupLocation: mongoose.Schema.Types.Mixed,
    returnId: String,
    history: [
      {
        _id: false,
        status: String,
        providerStatus: String,
        at: String,
        location: String,
      },
    ],
    lastCarrierEventAt: Date,
    activeNdr: { type: mongoose.Schema.Types.ObjectId, ref: "Ndr" },
    resolutionStatus: String,
    resolutionRequestedAt: Date,
    reattemptDate: String,
    returnReceipt: mongoose.Schema.Types.Mixed,
    codCollection: mongoose.Schema.Types.Mixed,
    bookedAt: Date,
    cancelledAt: Date,
    deliveredAt: Date,
    lastSyncAt: Date,
    nextPollAt: Date,
    estimatedDelivery: String,
    failureReason: String,
    retryCount: { type: Number, default: 0 },
    cancellationPending: Boolean,
    cancellationIntent: String,
    cancellationConflict: String,
    cancellationRequestedAt: Date,
    cancellationAcceptedAt: Date,
    mockFault: String,
    mockNdrFault: String,
    mockCancelOutcome: String,
  },
  { timestamps: true, optimisticConcurrency: true },
);
shipmentSchema.index(
  { mode: 1, awb: 1 },
  { unique: true, partialFilterExpression: { awb: { $type: "string" } } },
);

shipmentSchema.index({ mode: 1, nextPollAt: 1 });
shipmentSchema.index({ mode: 1, "previousBookings.awb": 1 });
shipmentSchema.index({ mode: 1, cancellationPending: 1, nextPollAt: 1 });
shipmentSchema.index({ mode: 1, provider: 1, status: 1, updatedAt: -1 });

export default mongoose.model("Shipment", shipmentSchema);
