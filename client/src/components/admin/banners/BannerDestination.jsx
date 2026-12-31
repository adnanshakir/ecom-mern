"use client";

import { useEffect, useState } from "react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { getProducts } from "@/services/admin/products";
import { getCategories } from "@/services/admin/categories";

export function BannerDestination({ value, onChange, disabled }) {
  const [kind, setKind] = useState("");
  const [search, setSearch] = useState("");
  const [matches, setMatches] = useState([]);
  const [message, setMessage] = useState("");

  useEffect(() => {
    if (!kind) return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      setMessage("Loading destinations…");
      setMatches([]);
      try {
        const response =
          kind === "product"
            ? await getProducts({ status: "active", search, limit: 8 }, controller.signal)
            : await getCategories(false, controller.signal);
        if (controller.signal.aborted) return;
        const items = response.data.data
          .filter(
            (item) =>
              kind === "product" ||
              (item.isActive && item.name.toLowerCase().includes(search.toLowerCase()))
          )
          .slice(0, 8);
        setMatches(items);
        setMessage(items.length ? "" : "No matching destinations.");
      } catch {
        if (!controller.signal.aborted) setMessage("Could not load destinations.");
      }
    }, 250);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [kind, search]);

  return (
    <div className="grid gap-2">
      <label className="grid gap-1 text-sm">
        Destination link
        <Input
          value={value || ""}
          disabled={disabled}
          placeholder="/category/all"
          onChange={(e) => onChange(e.target.value)}
        />
      </label>
      {!disabled && (
        <div className="flex flex-wrap gap-2">
          {["product", "category"].map((type) => (
            <Button
              key={type}
              type="button"
              size="sm"
              variant="outline"
              aria-pressed={kind === type}
              onClick={() => {
                setMatches([]);
                setSearch("");
                setKind(kind === type ? "" : type);
              }}
            >
              Link a {type}
            </Button>
          ))}
        </div>
      )}
      {kind && (
        <>
          <Input
            type="search"
            aria-label={"Search " + kind + " destinations"}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <p role="status">{message}</p>
          <ul>
            {matches.map((item) => (
              <li key={item._id}>
                <button
                  className="w-full rounded px-2 py-1 text-left hover:bg-muted"
                  onClick={() => {
                    onChange("/" + kind + "/" + item.slug);
                    setKind("");
                  }}
                  type="button"
                >
                  {item.name}
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
