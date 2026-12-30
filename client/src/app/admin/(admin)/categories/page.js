"use client";

import { useState } from "react";
import Link from "next/link";
import { ImageThumbnail } from "@/components/admin/ImageThumbnail";
import { useSelector } from "react-redux";
import {
  Loader2,
  Pencil,
  Plus,
  Trash2,
  ChevronRight,
  ChevronDown,
  Upload,
  Link as LinkIcon,
  X,
  ImageIcon,
} from "lucide-react";

import { useCategories } from "@/hooks/admin/useCategories";
import { buildChildrenMap } from "@/lib/categoryTree";
import { ImageUploader } from "@/components/admin/products/ImageUploader";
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
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectItem,
} from "@/components/ui/select";
import {
  Form,
  FormField,
  FormItem,
  FormLabel,
  FormControl,
  FormMessage,
} from "@/components/ui/form";

const CAN_WRITE_ROLES = ["super_admin", "admin"];

export default function CategoriesPage() {
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState("");
  const [desc, setDesc] = useState(false);
  const matches = (item) =>
    (item.name + " " + item.slug).toLowerCase().includes(search.toLowerCase()) &&
    (!status || item.isActive === (status === "active"));
  const role = useSelector((state) => state.auth.user?.role);
  const canWrite = CAN_WRITE_ROLES.includes(role);

  const {
    categories,
    loading,
    error,
    isExpanded,
    toggleExpanded,
    expandAll,
    collapseAll,
    dialogOpen,
    setDialogOpen,
    editingCategory,
    form,
    formError,
    submitting,
    toggleStatus,
    openCreateDialog,
    openEditDialog,
    submit,
    remove,
    parentOptions, // now computed in useCategories per your update
    confirmState,
    handleConfirm,
    handleCancel,
  } = useCategories(true);

  const childrenMap = buildChildrenMap(categories);
  const categoryNames = new Map(categories.map((c) => [c._id, c.name]));
  const roots = childrenMap.get(null) || [];

  const renderRows = (nodes, depth) =>
    [...nodes]
      .sort((a, b) => (desc ? -1 : 1) * a.name.localeCompare(b.name))
      .flatMap((category) => {
        const children = childrenMap.get(category._id) || [];
        const hasChildren = children.length > 0;
        const expanded = !search && !status && isExpanded(category._id);
        const imageUrl = category.image?.url;

        const row = (
          <TableRow
            key={category._id}
            className={hasChildren ? "cursor-pointer select-none" : undefined}
            onClick={hasChildren ? () => toggleExpanded(category._id) : undefined}
          >
            <TableCell>
              <div
                style={{ paddingLeft: `${depth * 1.5}rem` }}
                className="flex items-center gap-2.5"
              >
                {/* Expand / collapse toggle */}
                {hasChildren ? (
                  <button
                    aria-expanded={expanded}
                    title="Toggle subcategories"
                    aria-label={"Toggle subcategories of " + category.name}
                    type="button"
                    onClick={(event) => {
                      event.stopPropagation();
                      toggleExpanded(category._id);
                    }}
                    className="flex items-center justify-center size-5 rounded text-muted-foreground hover:text-foreground transition-colors"
                  >
                    {expanded ? (
                      <ChevronDown className="size-4" />
                    ) : (
                      <ChevronRight className="size-4" />
                    )}
                  </button>
                ) : (
                  <span className="inline-block size-5" />
                )}

                {/* Category Thumbnail */}
                <ImageThumbnail src={imageUrl} name={category.name} />

                <span className="font-medium whitespace-nowrap">{category.name}</span>
              </div>
            </TableCell>
            <TableCell>
              <span className="text-muted-foreground text-sm">{category.slug || "—"}</span>
            </TableCell>
            <TableCell>{categoryNames.get(category.parent) || "Root"}</TableCell>
            <TableCell>{children.length}</TableCell>
            {[
              ["total", ""],
              ["active", "&status=active"],
            ].map(([k, q]) => (
              <TableCell key={k}>
                <Link
                  onClick={(e) => e.stopPropagation()}
                  className="underline"
                  href={"/admin/products?category=" + category._id + q}
                >
                  {category.counts?.[k] ?? 0}
                </Link>
              </TableCell>
            ))}
            <TableCell>
              <Link
                className="underline"
                onClick={(e) => e.stopPropagation()}
                href={"/admin/products?categoryTree=" + category._id}
              >
                {category.counts?.includingChildren ?? 0}
              </Link>
            </TableCell>
            <TableCell>
              {canWrite ? (
                <button
                  className="rounded underline decoration-dotted underline-offset-4"
                  title={"Change " + category.name + " status"}
                  onClick={(e) => {
                    e.stopPropagation();
                    toggleStatus(category);
                  }}
                >
                  {category.isActive ? "Active" : "Inactive"}
                </button>
              ) : (
                <span>{category.isActive ? "Active" : "Inactive"}</span>
              )}
            </TableCell>
            {canWrite && (
              <TableCell className="text-right">
                <Button
                  variant="ghost"
                  onClick={(e) => {
                    e.stopPropagation();
                    openCreateDialog(category._id);
                  }}
                >
                  Add subcategory
                </Button>
                <Button
                  variant="ghost"
                  aria-label="Edit category"
                  title="Edit category"
                  size="icon"
                  onClick={(event) => {
                    event.stopPropagation();
                    openEditDialog(category);
                  }}
                >
                  <Pencil className="size-4" />
                </Button>
                <Button
                  variant="ghost"
                  aria-label="Delete category"
                  title="Delete category"
                  size="icon"
                  onClick={(event) => {
                    event.stopPropagation();
                    remove(category);
                  }}
                >
                  <Trash2 className="size-4" />
                </Button>
              </TableCell>
            )}
          </TableRow>
        );

        return hasChildren && expanded ? [row, ...renderRows(children, depth + 1)] : [row];
      });

  return (
    <div className="grid gap-4">
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-semibold">Categories</h1>
        {canWrite && (
          <Button onClick={openCreateDialog}>
            <Plus className="size-4" />
            New category
          </Button>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Input
          type="search"
          aria-label="Search categories"
          className="sm:w-64"
          placeholder="Search categories"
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
        <Button variant="ghost" onClick={expandAll}>
          Expand all
        </Button>
        <Button variant="ghost" onClick={collapseAll}>
          Collapse all
        </Button>
      </div>
      {loading && (
        <div className="flex items-center gap-2 text-muted-foreground">
          <Loader2 className="size-4 animate-spin" />
          Loading categories...
        </div>
      )}

      {!loading && error && <p className="text-sm text-destructive">{error}</p>}

      {!loading && !error && (
        <div className="w-full overflow-x-auto rounded-lg border bg-card">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Category</TableHead>
                <TableHead>Slug</TableHead>
                <TableHead>Parent</TableHead>
                <TableHead>Children</TableHead>
                <TableHead>Direct products</TableHead>
                <TableHead>Direct active</TableHead>
                <TableHead>Including descendants</TableHead>
                <TableHead>Status</TableHead>
                {canWrite && <TableHead className="text-right">Actions</TableHead>}
              </TableRow>
            </TableHeader>
            <TableBody>
              {!categories.some(matches) && (
                <TableRow>
                  <TableCell colSpan={canWrite ? 4 : 3} className="text-muted-foreground">
                    No matching categories.
                  </TableCell>
                </TableRow>
              )}
              {renderRows(search || status ? categories.filter(matches) : roots, 0)}
            </TableBody>
          </Table>
        </div>
      )}

      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent className="w-[95vw] max-w-[95vw] sm:max-w-md max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{editingCategory ? "Edit category" : "New category"}</DialogTitle>
            <DialogDescription>
              {editingCategory
                ? "Update this category's details and thumbnail image."
                : "Add a new category for products to reference."}
            </DialogDescription>
          </DialogHeader>

          <Form {...form}>
            <form onSubmit={form.handleSubmit(submit)} className="grid gap-4 w-full " noValidate>
              <FormField
                control={form.control}
                name="name"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Name</FormLabel>
                    <FormControl>
                      <Input placeholder="Footwear" {...field} />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />

              <FormField
                control={form.control}
                name="parent"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Parent category (optional)</FormLabel>
                    <Select
                      value={field.value || "none"}
                      onValueChange={(val) => field.onChange(val === "none" ? "" : val)}
                    >
                      <FormControl>
                        <SelectTrigger className="w-full">
                          <SelectValue placeholder="None (top-level)" />
                        </SelectTrigger>
                      </FormControl>
                      <SelectContent>
                        <SelectItem value="none">None (top-level)</SelectItem>
                        {parentOptions.map((c) => (
                          <SelectItem key={c._id} value={c._id}>
                            {"—".repeat(c.depth)}
                            {c.depth > 0 ? " " : ""}
                            {c.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <FormMessage />
                  </FormItem>
                )}
              />

              <FormField
                control={form.control}
                name="image"
                render={({ field }) => (
                  <FormItem>
                    <ImageUploader
                      value={field.value}
                      onChange={field.onChange}
                      maxImages={1}
                      singleImage
                      label="Category Image (Optional)"
                    />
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
                  {editingCategory ? "Save changes" : "Create category"}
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
