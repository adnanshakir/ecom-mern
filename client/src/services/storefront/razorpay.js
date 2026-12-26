const RAZORPAY_SCRIPT = "https://checkout.razorpay.com/v1/checkout.js";
const LOAD_TIMEOUT_MS = 15_000;
let loading;

/** Load the Razorpay checkout constructor once it is available in the browser. */
export function loadRazorpay() {
  if (typeof window.Razorpay === "function") return Promise.resolve(window.Razorpay);
  if (loading) return loading;

  loading = new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = RAZORPAY_SCRIPT;
    script.async = true;
    const finish = (error) => {
      clearTimeout(timer);
      script.onload = null;
      script.onerror = null;
      if (error) {
        script.remove();
        reject(error);
      } else {
        resolve(window.Razorpay);
      }
    };
    const timer = setTimeout(
      () => finish(new Error("Payment gateway took too long to load")),
      LOAD_TIMEOUT_MS
    );
    script.onload = () =>
      finish(
        typeof window.Razorpay === "function" ? null : new Error("Payment gateway unavailable")
      );
    script.onerror = () => finish(new Error("Unable to load payment gateway"));
    document.body.appendChild(script);
  }).finally(() => {
    loading = undefined;
  });
  return loading;
}
