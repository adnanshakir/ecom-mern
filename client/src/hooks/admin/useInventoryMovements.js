"use client";

import { useState, useEffect } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";

import { getMovements, createMovement, getReconcile } from "@/services/admin/inventory";
import { movementSchema } from "@/schemas/admin/inventory";

const LIMIT = 20;

export function useInventoryMovements(variantId) {
  const [selection, setSelection] = useState({ variantId, page: 1, revision: 0 });
  const [history, setHistory] = useState(null);
  const [reconciliation, setReconciliation] = useState(null);
  const [reconciling, setReconciling] = useState(false);
  if (selection.variantId !== variantId) {
    setSelection({ variantId, page: 1, revision: selection.revision + 1 });
  }
  const { page } = selection;
  const current = history?.selection === selection ? history : null;
  const currentReconcile = reconciliation?.selection === selection ? reconciliation : null;
  const setPage = (page) =>
    setSelection((value) => (value.page === page ? value : { ...value, page }));
  const fetchMovements = () =>
    setSelection((value) => ({ ...value, revision: value.revision + 1 }));

  const [dialogOpen, setDialogOpen] = useState(false);
  const [formError, setFormError] = useState(null);
  const [submitting, setSubmitting] = useState(false);

  const form = useForm({
    resolver: zodResolver(movementSchema),
    defaultValues: { type: "restock", quantity: "", reason: "" },
  });

  useEffect(() => {
    const { variantId, page } = selection;
    if (!variantId) return;
    const controller = new AbortController();
    getMovements(variantId, { page, limit: LIMIT }, controller.signal).then(
      ({ data }) => {
        if (!controller.signal.aborted) setHistory({ selection, data });
      },
      (err) => {
        if (!controller.signal.aborted) {
          setHistory({
            selection,
            error: err.response?.data?.message || "Failed to load movement history",
          });
        }
      }
    );
    return () => controller.abort();
  }, [selection]);

  const openCreateDialog = () => {
    setFormError(null);
    form.reset({ type: "restock", quantity: "", reason: "" });
    setDialogOpen(true);
  };

  const closeDialog = () => {
    setDialogOpen(false);
    setFormError(null);
    form.reset();
  };

  const submit = async (values) => {
    try {
      setSubmitting(true);
      setFormError(null);
      await createMovement({
        variantId,
        ...values,
        reason: values.reason || undefined,
      });
      closeDialog();
      setPage(1); // a new movement should be visible immediately, on page 1
      fetchMovements();
    } catch (err) {
      setFormError(err.response?.data?.message || "Failed to record movement");
    } finally {
      setSubmitting(false);
    }
  };

  const reconcile = async () => {
    setReconciling(true);
    try {
      const { data } = await getReconcile(variantId);
      setReconciliation({ selection, result: data.data });
    } catch (err) {
      setReconciliation({
        selection,
        error: err.response?.data?.message || "Failed to reconcile stock",
      });
    } finally {
      setReconciling(false);
    }
  };

  return {
    movements: current?.data?.data ?? [],
    page,
    setPage,
    pagination: current?.data?.pagination ?? { total: 0, page, pages: 1 },
    loading: Boolean(variantId && !current),
    error: currentReconcile?.error || current?.error || null,

    dialogOpen,
    setDialogOpen,
    form,
    formError,
    submitting,

    openCreateDialog,
    closeDialog,
    submit,

    reconcileResult: currentReconcile?.result ?? null,
    reconciling,
    reconcile,

    fetchMovements,
  };
}
