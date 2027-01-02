import { createSlice, createAsyncThunk } from "@reduxjs/toolkit";
import {
  getCategories,
  createCategory,
  updateCategory,
  deleteCategory,
} from "@/services/admin/categories";

import { entityCacheState, trackEntityCache } from "@/redux/catalogEntityCache";

export const fetchCategories = createAsyncThunk(
  "categories/fetch",
  async (counts, { rejectWithValue }) => {
    try {
      const { data } = await getCategories(counts);
      return data.data;
    } catch (err) {
      return rejectWithValue(err.response?.data?.message || "Failed to load categories");
    }
  },
  {
    condition: (counts, { getState }) => {
      const state = getState().categories;
      return !state.loading || (counts && !state.requestingCounts);
    },
  }
);

export const addCategory = createAsyncThunk(
  "categories/add",
  async (payload, { rejectWithValue }) => {
    try {
      const { data } = await createCategory(payload);
      return data.data;
    } catch (err) {
      return rejectWithValue(err.response?.data?.message || "Failed to create category");
    }
  }
);

export const editCategory = createAsyncThunk(
  "categories/edit",
  async ({ id, payload }, { rejectWithValue }) => {
    try {
      const { data } = await updateCategory(id, payload);
      return data.data;
    } catch (err) {
      return rejectWithValue(err.response?.data?.message || "Failed to update category");
    }
  }
);

export const removeCategory = createAsyncThunk(
  "categories/remove",
  async (id, { rejectWithValue }) => {
    try {
      await deleteCategory(id);
      return id;
    } catch (err) {
      return rejectWithValue(err.response?.data?.message || "Failed to delete category");
    }
  }
);

const categoriesSlice = createSlice({
  name: "categories",
  initialState: entityCacheState,
  reducers: {},
  extraReducers: (builder) =>
    trackEntityCache(builder, {
      fetch: fetchCategories,
      add: addCategory,
      edit: editCategory,
      remove: removeCategory,
    }),
});

export default categoriesSlice.reducer;
