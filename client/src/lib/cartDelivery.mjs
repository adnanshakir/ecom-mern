export function deliveryAddress(state) {
  const saved = (state.customerAuth.user?.addresses || []).filter(
    (a) => /^[1-9]\d{5}$/.test(a.postalCode) && ["india", "in"].includes(a.country?.toLowerCase())
  );
  return (
    saved.find((a) => a._id === state.cart.deliveryAddressId) ||
    saved.find((a) => a.isDefault) ||
    saved[0]
  );
}
export function deliveryKey(state) {
  const address = deliveryAddress(state);
  if (
    !address ||
    state.customerAuth.status !== "authenticated" ||
    !state.cart.items.length ||
    state.cart.revision === null
  )
    return "";
  return JSON.stringify([
    state.customerAuth.user.id,
    address,
    state.cart.revision,
    state.cart.pricing?.quoteId,
    state.cart.paymentMethod,
    state.cart.deliveryRevision,
  ]);
}

// Cleanup invalidates the result even if a transport has already completed or ignores abort.
export function watchDeliveryQuote({ request, receive, refresh }) {
  const controller = new AbortController();
  const delay = setTimeout(async () => {
    let result;
    try {
      const { data } = await request(controller.signal);
      const { chargePaise, codFeePaise } = data.data.options[0];
      result = { chargePaise, ...(codFeePaise !== undefined && { codFeePaise }) };
    } catch (error) {
      result = { error: error.response?.data?.message || "Could not calculate delivery" };
    }
    if (!controller.signal.aborted) receive(result);
  }, 250);
  const expiry = setTimeout(refresh, 300000);
  return () => {
    controller.abort();
    clearTimeout(delay);
    clearTimeout(expiry);
  };
}
