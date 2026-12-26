import { combineReducers, configureStore } from "@reduxjs/toolkit";
import authReducer from "@/redux/slices/authSlice";
import brandsReducer from "@/redux/slices/brandsSlice";
import categoriesReducer from "@/redux/slices/categoriesSlice";
import customerAuthReducer from "@/redux/slices/customerAuthSlice";
import cartReducer from "@/redux/slices/cartSlice";
import wishlistReducer from "@/redux/slices/wishlistSlice";

const reducers = combineReducers({
  auth: authReducer,
  brands: brandsReducer,
  categories: categoriesReducer,
  customerAuth: customerAuthReducer,
  cart: cartReducer,
  wishlist: wishlistReducer,
});

function reducer(state, action) {
  const next = reducers(state, action);
  if (state && state.customerAuth.user?.id !== next.customerAuth.user?.id) {
    return {
      ...next,
      cart: cartReducer(undefined, { type: "cart/identityChanged" }),
      wishlist: wishlistReducer(undefined, { type: "wishlist/identityChanged" }),
    };
  }
  return next;
}

export const makeStore = () =>
  configureStore({ devTools: process.env.NODE_ENV !== "production", reducer });
