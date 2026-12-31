import { RoleGate } from "@/components/admin/RoleGate";
import { ProductEditor } from "@/components/admin/products/ProductEditor";

export default async function NewProductPage({ searchParams }) {
  const { brand } = await searchParams;
  return (
    <RoleGate allow={["super_admin", "admin"]}>
      <ProductEditor initialBrand={brand} />
    </RoleGate>
  );
}
