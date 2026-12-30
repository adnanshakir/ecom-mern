import api from "@/services/admin/axios";

export async function downloadCatalogCsv(kind, ids) {
  const template = ["template", "example"].includes(kind);
  const { data } = ids
    ? await api.post("/products/export", { ids }, { responseType: "blob" })
    : await api.get(template ? "/products/import/template" : "/products/export", {
        params: kind === "template" ? { blank: 1 } : undefined,
        responseType: "blob",
      });
  const url = URL.createObjectURL(data);
  const link = document.createElement("a");
  link.href = url;
  link.download =
    kind === "example"
      ? "fibio-example.csv"
      : template
        ? "fibio-product-template.csv"
        : "fibio-product-catalog.csv";
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export const previewImport = (file) => {
  const formData = new FormData();
  formData.append("file", file);
  return api.post("/products/import/preview", formData, {
    headers: { "Content-Type": "multipart/form-data" },
  });
};

export const confirmImport = (fileName, products) =>
  api.post("/products/import/confirm", { fileName, products });

export const rollbackImport = (importJobId) => api.post(`/products/import/${importJobId}/rollback`);

export const getImportJobs = (params) => api.get("/products/import", { params });

export const getImportJob = (id) => api.get(`/products/import/${id}`);
