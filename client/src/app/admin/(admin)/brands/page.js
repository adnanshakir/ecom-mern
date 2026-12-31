"use client";

import { useState } from "react";
import Link from "next/link";
import { ImageThumbnail } from "@/components/admin/ImageThumbnail";
import { useSelector } from "react-redux";
import { Loader2, Pencil, Plus, Trash2 } from "lucide-react";

import { useBrands } from "@/hooks/admin/useBrands";
import { ApiErrorSummary } from "@/components/shared/ApiErrorSummary";
import { ConfirmDialog } from "@/components/shared/ConfirmDialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import {
  Table,
  TableHeader,
  TableBody,
  TableHead,
  TableRow,
  TableCell,
} from "@/components/ui/table";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import {
  Form,
  FormField,
  FormItem,
  FormLabel,
  FormControl,
  FormMessage,
} from "@/components/ui/form";

const CAN_WRITE_ROLES = ["super_admin", "admin"];

export default function BrandsPage() {
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState("");
  const [desc, setDesc] = useState(false);
  const matches = (item) =>
    (item.name + " " + item.slug).toLowerCase().includes(search.toLowerCase()) &&
    (!status || item.isActive === (status === "active"));
  const role = useSelector((state) => state.auth.user?.role);
  const canWrite = CAN_WRITE_ROLES.includes(role);

  const {
    brands,
    loading,
    error,
    dialogOpen,
    setDialogOpen,
    editingBrand,
    formError,
    submitting,
    form,
    toggleStatus,
    openCreateDialog,
    openEditDialog,
    submit: onSubmit,
    remove,
    confirmState,
    handleConfirm,
    handleCancel,
  } = useBrands(true);

  return (
    <div className="grid gap-4">
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-semibold">Brands</h1>
        {canWrite && (
          <Button onClick={openCreateDialog}>
            <Plus className="size-4" />
            New brand
          </Button>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Input
          type="search"
          aria-label="Search brands"
          className="sm:w-64"
          placeholder="Search brands"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <select
          className="rounded border bg-background p-2"
          aria-label="Filter by status"
          value={status}
          onChange={(e) => setStatus(e.target.value)}
        >
          <option value="">All statuses</option>
          <option value="active">Active</option>
          <option value="inactive">Inactive</option>
        </select>
        <Button variant="outline" onClick={() => setDesc(!desc)}>
          {desc ? "Name Z?A" : "Name A?Z"}
        </Button>
      </div>
      {loading && (
        <div className="flex items-center gap-2 text-muted-foreground">
          <Loader2 className="size-4 animate-spin" />
          Loading brands...
        </div>
      )}

      {!loading && error && <p className="text-sm text-destructive">{error}</p>}

      {!loading && !error && (
        <div className="w-full overflow-x-auto rounded-lg border bg-card">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Brand</TableHead>
                <TableHead>Slug</TableHead>
                {["Products", "Active", "Draft", "Low stock", "Out of stock"].map((h) => (
                  <TableHead key={h}>{h}</TableHead>
                ))}
                <TableHead>Status</TableHead>
                {canWrite && <TableHead className="text-right">Actions</TableHead>}
              </TableRow>
            </TableHeader>
            <TableBody>
              {!brands.some(matches) && (
                <TableRow>
                  <TableCell colSpan={canWrite ? 3 : 2} className="text-muted-foreground">
                    No matching brands.
                  </TableCell>
                </TableRow>
              )}
              {brands
                .filter(matches)
                .sort((a, b) => (desc ? -1 : 1) * a.name.localeCompare(b.name))
                .map((brand) => (
                  <TableRow key={brand._id}>
                    <TableCell>
                      <span className="flex items-center gap-2">
                        <ImageThumbnail src={brand.logo} name={brand.name} />
                        {brand.name}
                      </span>
                    </TableCell>
                    <TableCell>{brand.slug}</TableCell>
                    {[
                      ["total", ""],
                      ["active", "&status=active"],
                      ["draft", "&status=draft"],
                      ["low", "&stock=low"],
                      ["out", "&stock=out"],
                    ].map(([k, query]) => (
                      <TableCell key={k}>
                        <Link
                          className="underline"
                          href={"/admin/products?brand=" + brand._id + query}
                        >
                          {brand.counts?.[k] ?? 0}
                        </Link>
                      </TableCell>
                    ))}
                    <TableCell>
                      {canWrite ? (
                        <button
                          className="rounded underline decoration-dotted underline-offset-4"
                          title={"Change " + brand.name + " status"}
                          onClick={(e) => {
                            e.stopPropagation();
                            toggleStatus(brand);
                          }}
                        >
                          {brand.isActive ? "Active" : "Inactive"}
                        </button>
                      ) : (
                        <span>{brand.isActive ? "Active" : "Inactive"}</span>
                      )}
                    </TableCell>
                    {canWrite && (
                      <TableCell className="text-right">
                        <Link href={"/admin/products/new?brand=" + brand._id}>Add product</Link>
                        <Button
                          variant="ghost"
                          size="icon"
                          title="Edit brand"
                          aria-label="Edit brand"
                          onClick={() => openEditDialog(brand)}
                        >
                          <Pencil className="size-4" />
                        </Button>
                        <Button
                          variant="ghost"
                          size="icon"
                          title="Delete brand"
                          aria-label="Delete brand"
                          onClick={() => remove(brand)}
                        >
                          <Trash2 className="size-4" />
                        </Button>
                      </TableCell>
                    )}
                  </TableRow>
                ))}
            </TableBody>
          </Table>
        </div>
      )}

      {/* Create / Edit Dialog */}
      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent className="w-[95vw] max-w-[95vw] sm:max-w-md max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{editingBrand ? "Edit brand" : "New brand"}</DialogTitle>
            <DialogDescription>
              {editingBrand
                ? "Update this brand's details."
                : "Add a new brand for products to reference."}
            </DialogDescription>
          </DialogHeader>

          <Form {...form}>
            <form onSubmit={form.handleSubmit(onSubmit)} className="grid gap-4" noValidate>
              <FormField
                control={form.control}
                name="name"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Name</FormLabel>
                    <FormControl>
                      <Input placeholder="Nike" {...field} />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />

              <FormField
                control={form.control}
                name="logo"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Logo URL (optional)</FormLabel>
                    <FormControl>
                      <Input placeholder="https://..." {...field} />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />

              <FormField
                control={form.control}
                name="isActive"
                render={({ field }) => (
                  <FormItem className="flex flex-row items-center justify-between">
                    <FormLabel>Active</FormLabel>
                    <FormControl>
                      <Switch checked={field.value} onCheckedChange={field.onChange} />
                    </FormControl>
                  </FormItem>
                )}
              />

              <ApiErrorSummary message={formError} />

              <DialogFooter>
                <Button type="submit" disabled={submitting}>
                  {submitting && <Loader2 className="animate-spin" />}
                  {editingBrand ? "Save changes" : "Create brand"}
                </Button>
              </DialogFooter>
            </form>
          </Form>
        </DialogContent>
      </Dialog>

      {/* Delete Confirm Dialog */}
      <ConfirmDialog {...confirmState} onConfirm={handleConfirm} onCancel={handleCancel} />
    </div>
  );
}
