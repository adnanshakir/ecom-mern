export function createMockSmsProvider({ logMockOtp }) {
  return {
    async send(message) {
      if (logMockOtp && message.template === "phone-verification") {
        console.info(`[Local SMS to ***${message.to.slice(-4)}] ${message.variables.code}`);
      }
      return { status: "accepted", requestId: null };
    },
  };
}
