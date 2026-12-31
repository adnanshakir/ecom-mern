"use client";

import { useState, useEffect } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";

import { getProduct, updateProduct } from "@/services/admin/products";
import { productDetailsSchema } from "@/schemas/admin/product";
import { cleanOptionTypes } from "@/lib/productSanitizers";

export function useEditProduct(productId) {
  const [loaded, setLoaded] = useState(null);
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState(null);
  const [saved, setSaved] = useState(false);

  const form = useForm({
    resolver: zodResolver(productDetailsSchema),
    defaultValues: {
      name: "",
      description: "",
      keyFeatures: "",
      productDimensions: "",
      seo: {
        metaTitle: "",
        metaDescription: "",
        keywords: "",
      },
      optionTypes: [],
      category: "",
      brand: "",
      status: "draft",
      featured: false,
      images: [],
    },
  });

  const { reset } = form;
  useEffect(() => {
    if (!productId) return;

    const controller = new AbortController();
    getProduct(productId, controller.signal)
      .then(({ data }) => {
        if (controller.signal.aborted) return;
        const product = data.data;
        reset({
          name: product.name || "",
          description: product.description || "",
          keyFeatures: product.keyFeatures || "",
          productDimensions: product.productDimensions || "",
          seo: {
            metaTitle: product.seo?.metaTitle || "",
            metaDescription: product.seo?.metaDescription || "",
            keywords: Array.isArray(product.seo?.keywords)
              ? product.seo.keywords.join(", ")
              : product.seo?.keywords || "",
          },
          optionTypes: (product.optionTypes || []).map((ot) => ({
            name: ot.name,
            values: (ot.values || []).map((v) => ({ value: v })),
          })),
          category: product.category?._id || product.category || "",
          brand: product.brand?._id || product.brand || "",
          status: product.status || "draft",
          featured: !!product.featured,
          images: product.images || [],
        });
        setLoaded({ id: productId });
      })
      .catch((err) => {
        if (!controller.signal.aborted) {
          setLoaded({
            id: productId,
            error: err.response?.data?.message || "Failed to load product",
          });
        }
      });
    return () => controller.abort();
  }, [productId, reset]);

  const submit = async (values) => {
    setSubmitting(true);
    setFormError(null);
    setSaved(false);

    const formattedKeywords =
      typeof values.seo?.keywords === "string"
        ? values.seo.keywords
            .split(",")
            .map((k) => k.trim())
            .filter(Boolean)
        : Array.isArray(values.seo?.keywords)
          ? values.seo.keywords
          : [];

    const payload = {
      ...values,
      keyFeatures: values.keyFeatures || "",
      productDimensions: values.productDimensions || "",
      seo: {
        metaTitle: values.seo?.metaTitle || "",
        metaDescription: values.seo?.metaDescription || "",
        keywords: formattedKeywords,
      },
      images: values.images || [],
      optionTypes: cleanOptionTypes(values.optionTypes) || [],
    };

    try {
      await updateProduct(productId, payload);
      setSaved(true);
      return true;
    } catch (err) {
      setFormError(err.response?.data?.message || "Failed to save product");
      return false;
    } finally {
      setSubmitting(false);
    }
  };

  return {
    form,
    loading: !loaded || loaded.id !== productId,
    loadError: loaded?.id === productId ? loaded.error : null,
    submit,
    submitting,
    formError,
    saved,
  };
}
