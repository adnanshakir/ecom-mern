import { RoleGate } from "@/components/admin/RoleGate";
import { ProductEditor } from "@/components/admin/products/ProductEditor";

export default function NewProductPage() {
  return (
    <RoleGate allow={["super_admin", "admin"]}>
      <ProductEditor />
    </RoleGate>
  );
}
