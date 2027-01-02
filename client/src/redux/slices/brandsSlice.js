import { createSlice, createAsyncThunk } from "@reduxjs/toolkit";
import { getBrands, createBrand, updateBrand, deleteBrand } from "@/services/admin/brands";

import { entityCacheState, trackEntityCache } from "@/redux/catalogEntityCache";

export const fetchBrands = createAsyncThunk(
  "brands/fetch",
  async (counts, { rejectWithValue }) => {
    try {
      const { data } = await getBrands(counts);
      return data.data;
    } catch (err) {
      return rejectWithValue(err.response?.data?.message || "Failed to load brands");
    }
  },
  {
    condition: (counts, { getState }) => {
      const state = getState().brands;
      return !state.loading || (counts && !state.requestingCounts);
    },
  }
);

export const addBrand = createAsyncThunk("brands/add", async (payload, { rejectWithValue }) => {
  try {
    const { data } = await createBrand(payload);
    return data.data;
  } catch (err) {
    return rejectWithValue(err.response?.data?.message || "Failed to create brand");
  }
});

export const editBrand = createAsyncThunk(
  "brands/edit",
  async ({ id, payload }, { rejectWithValue }) => {
    try {
      const { data } = await updateBrand(id, payload);
      return data.data;
    } catch (err) {
      return rejectWithValue(err.response?.data?.message || "Failed to update brand");
    }
  }
);

export const removeBrand = createAsyncThunk("brands/remove", async (id, { rejectWithValue }) => {
  try {
    await deleteBrand(id);
    return id;
  } catch (err) {
    return rejectWithValue(err.response?.data?.message || "Failed to delete brand");
  }
});

const brandsSlice = createSlice({
  name: "brands",
  initialState: entityCacheState,
  reducers: {},
  extraReducers: (builder) =>
    trackEntityCache(builder, {
      fetch: fetchBrands,
      add: addBrand,
      edit: editBrand,
      remove: removeBrand,
    }),
});

export default brandsSlice.reducer;
