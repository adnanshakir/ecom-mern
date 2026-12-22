function selectAddress(addresses, selected) {
  return (
    addresses.find((address) => address._id === selected) ||
    addresses.find((address) => address.isDefault) ||
    addresses[0]
  );
}

export function selectedSavedAddress(state) {
  return selectAddress(state.customerAuth.user?.addresses ?? [], state.cart.deliveryAddressId);
}

export function isDomesticAddress(address) {
  return (
    /^[1-9]\d{5}$/.test(address.postalCode) &&
    ["india", "in"].includes(address.country?.toLowerCase())
  );
}

export function deliveryAddress(state) {
  return selectAddress(
    (state.customerAuth.user?.addresses ?? []).filter(isDomesticAddress),
    state.cart.deliveryAddressId
  );
}

export function addressFingerprint(address) {
  if (!address) return "";
  return JSON.stringify([
    address._id,
    address.fullName,
    address.phone,
    address.line1,
    address.line2,
    address.city,
    address.state,
    address.postalCode,
    address.country,
  ]);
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
    addressFingerprint(address),
    state.cart.revision,
    state.cart.pricing?.quoteId,
    state.cart.paymentMethod,
    state.cart.deliveryRevision,
  ]);
}

// Cleanup invalidates the result even if a transport has already completed or ignores abort.
export function watchDeliveryQuote({ request, receive, refresh, cachedExpiresAt }) {
  const controller = new AbortController();
  const remaining = cachedExpiresAt - Date.now();
  const delay =
    remaining > 0
      ? null
      : setTimeout(async () => {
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
  const expiry = setTimeout(refresh, remaining > 0 ? remaining : 300000);
  return () => {
    controller.abort();
    clearTimeout(delay);
    clearTimeout(expiry);
  };
}
