export async function downloadDocument(api, id, kind) {
  const response = await api.get("/shipping/" + id + "/" + kind, {
    params: { download: 1 },
    responseType: "blob",
  });
  const url = URL.createObjectURL(response.data);
  try {
    const link = document.createElement("a");
    link.href = url;
    link.download = kind + "-" + id + (response.data.type.includes("pdf") ? ".pdf" : ".txt");
    link.click();
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}
