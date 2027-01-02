"use client";

import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { ImageThumbnail } from "@/components/admin/ImageThumbnail";
import { uploadImages } from "@/services/admin/images";
import { ImageUploader } from "./ImageUploader";
import { EditorField, editorSelect } from "./ProductEditorFields";

const normal = (value) => value?.trim().toLowerCase();
const optionKey = ({ name, value }) => JSON.stringify([normal(name), normal(value)]);

export function sharedGallery(product, row) {
  const matching = product.attributeGalleries?.filter(
    (gallery) =>
      gallery.images.length &&
      row.options?.some((option) => optionKey(option) === optionKey(gallery))
  );
  return matching?.find(({ name }) => /colou?r/i.test(name)) ?? matching?.[0];
}

export function inheritedGallery(product, row) {
  return sharedGallery(product, row)?.images ?? product.images ?? [];
}

export function useCatalogImageUpload() {
  const uploads = useRef(new Map());
  return async (files) => {
    const keys = await Promise.all(
      files.map(async (file) => {
        const digest = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
        return Array.from(new Uint8Array(digest)).join(",");
      })
    );
    const fresh = new Map();
    for (const [index, key] of keys.entries()) {
      if (!uploads.current.has(key)) fresh.set(key, files[index]);
    }
    if (fresh.size) {
      const result = uploadImages([...fresh.values()]).then(({ data }) => data.data);
      [...fresh.keys()].forEach((key, index) => {
        const image = result
          .then((items) => {
            if (!items?.[index]?.url) throw new Error("The upload did not return an image.");
            return items[index];
          })
          .catch((error) => {
            uploads.current.delete(key);
            throw error;
          });
        uploads.current.set(key, image);
      });
    }
    return { data: { data: await Promise.all(keys.map((key) => uploads.current.get(key))) } };
  };
}

export function AttributeGalleries({ rows, galleries, onChange, uploadService }) {
  const [group, setGroup] = useState("");
  const [chosen, setChosen] = useState("");
  const options = new Map();
  for (const option of [...rows.flatMap((row) => row.options), ...galleries])
    options.set(optionKey(option), option);
  if (!options.size) return null;

  const groups = [
    ...new Map([...options.values()].map((option) => [normal(option.name), option.name])),
  ];
  const currentGroup = groups.some(([key]) => key === group)
    ? group
    : (groups.find(([key]) => /colou?r/.test(key))?.[0] ?? groups[0][0]);
  const scoped = [...options].filter(([, option]) => normal(option.name) === currentGroup);
  const selected = scoped.some(([key]) => key === chosen) ? chosen : scoped[0][0];
  const entry = options.get(selected);
  const current = galleries.find((item) => optionKey(item) === selected);
  const matching = rows.filter((row) =>
    row.options.some((option) => optionKey(option) === selected)
  );
  const inheriting = matching.filter((row) => !row.images.length);
  return (
    <section
      className="grid min-w-0 gap-3 rounded-lg bg-muted/25 p-3"
      aria-labelledby="shared-gallery-title"
    >
      <h3 id="shared-gallery-title" className="font-medium">
        Shared variant images
      </h3>
      <p className="text-sm text-muted-foreground">
        Choose a colour or another option to upload one set of photos for all matching variants.
      </p>
      <div className="grid gap-2 sm:grid-cols-2">
        <EditorField label="Group by">
          <select
            className={editorSelect}
            value={currentGroup}
            onChange={(event) => setGroup(event.target.value)}
          >
            {groups.map(([key, label]) => (
              <option value={key} key={key}>
                {label}
              </option>
            ))}
          </select>
        </EditorField>
        <EditorField label="Shared variant gallery">
          <select
            className={editorSelect}
            value={selected}
            onChange={(event) => setChosen(event.target.value)}
          >
            {scoped.map(([key, { name, value }]) => (
              <option value={key} key={key}>
                {name} · {value}
              </option>
            ))}
          </select>
        </EditorField>
      </div>
      <p className="text-sm text-muted-foreground">
        {inheriting.length} of {matching.length} matching variants can use the {entry.value}{" "}
        gallery.
      </p>
      <ImageUploader
        key={selected}
        sortable
        label={entry.value + " images"}
        images={current?.images ?? []}
        uploadService={uploadService}
        onChange={(images) =>
          onChange((previous) => {
            const updated = { name: entry.name, value: entry.value, images };
            if (!images.length)
              return previous.filter((gallery) => optionKey(gallery) !== selected);
            if (!previous.some((gallery) => optionKey(gallery) === selected))
              return [...previous, updated];
            return previous.map((gallery) => (optionKey(gallery) === selected ? updated : gallery));
          })
        }
      />
    </section>
  );
}

export function VariantGallery({ id, row, inherited, shared, onChange, onApply, uploadService }) {
  const effective = row.images.length ? row.images : inherited;
  const source = row.images.length
    ? "Individual override"
    : shared
      ? `Uses ${shared.value} gallery`
      : "Uses product gallery";
  return (
    <details id={id} className="min-w-0 flex-1 text-sm">
      <summary className="group flex cursor-pointer flex-wrap items-center gap-2 rounded-md focus-visible:outline-2 focus-visible:outline-ring">
        {effective.slice(0, 2).map(({ url }) => (
          <ImageThumbnail
            key={url}
            src={url}
            name="Variant image"
            className="size-7 shrink-0 rounded"
          />
        ))}
        <span className="min-w-0 break-words">
          Variant images · {source} · {effective.length}
        </span>
        <span className="ml-auto text-xs font-medium underline-offset-2 group-hover:underline">
          {row.images.length ? "Edit override" : "Override images"}
        </span>
      </summary>
      <div className="mt-2 grid gap-2">
        <p className="text-xs text-muted-foreground">
          Upload here to override the shared images for this variant.
        </p>
        <ImageUploader
          sortable
          label="Individual override"
          images={row.images}
          onChange={onChange}
          uploadService={uploadService}
        />
        <div className="flex flex-wrap gap-2">
          {row.images.length > 0 && (
            <Button type="button" size="sm" variant="outline" onClick={() => onChange([])}>
              Use inherited images
            </Button>
          )}
          {onApply && effective.length > 0 && effective.length <= 4 && (
            <Button size="sm" type="button" variant="outline" onClick={() => onApply(effective)}>
              Copy these images to selected variants
            </Button>
          )}
        </div>
      </div>
    </details>
  );
}
