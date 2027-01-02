"use client";

import { AdminEditorSkeleton } from "@/components/admin/AdminSkeleton";
import { useParams } from "next/navigation";
import { RoleGate } from "@/components/admin/RoleGate";
import { ProductEditor } from "@/components/admin/products/ProductEditor";
import { useProduct } from "@/hooks/admin/useProduct";

export default function ProductDetailPage() {
  const { id } = useParams();
  const { product, loading, error } = useProduct(id);
  return (
    <RoleGate allow={["super_admin", "admin"]}>
      {loading ? (
        <AdminEditorSkeleton />
      ) : error ? (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      ) : (
        product && <ProductEditor key={product._id} product={product} />
      )}
    </RoleGate>
  );
}
