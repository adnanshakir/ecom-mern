export const entityCacheState = {
  items: [],
  loading: false,
  error: null,
  fetched: false,
  requestId: null,
  requestingCounts: false,
  pendingChanges: {},
};

export function trackEntityCache(builder, { fetch, add, edit, remove }) {
  function update(state, id, item) {
    const items = new Map(state.items.map((entry) => [entry._id, entry]));
    if (item) items.set(id, { ...items.get(id), ...item });
    else items.delete(id);
    state.items = [...items.values()].sort((left, right) => left.name.localeCompare(right.name));
    if (state.loading) state.pendingChanges[id] = items.get(id) ?? null;
  }

  function finished(state) {
    state.loading = false;
    state.requestId = null;
    state.requestingCounts = false;
    state.pendingChanges = {};
  }

  builder
    .addCase(fetch.pending, (state, action) => {
      state.loading = true;
      state.error = null;
      state.requestId = action.meta.requestId;
      state.requestingCounts = Boolean(action.meta.arg);
    })
    .addCase(fetch.fulfilled, (state, action) => {
      if (state.requestId !== action.meta.requestId) return;
      const changes = state.pendingChanges;
      const items = new Map(action.payload.map((entry) => [entry._id, entry]));
      for (const [id, entry] of Object.entries(changes)) {
        if (entry) items.set(id, { ...items.get(id), ...entry });
        else items.delete(id);
      }
      state.items = [...items.values()].sort((left, right) => left.name.localeCompare(right.name));
      state.fetched = true;
      finished(state);
    })
    .addCase(fetch.rejected, (state, action) => {
      if (state.requestId !== action.meta.requestId) return;
      state.error = action.payload;
      finished(state);
    })
    .addCase(add.fulfilled, (state, action) => update(state, action.payload._id, action.payload))
    .addCase(edit.fulfilled, (state, action) => update(state, action.payload._id, action.payload))
    .addCase(remove.fulfilled, (state, action) => update(state, action.payload, null));
}
