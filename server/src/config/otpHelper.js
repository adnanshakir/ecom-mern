import { getSessionFromCtx } from "better-auth/api";
import { isMasterOtpMatch } from "../utils/masterOtp.js";

// Install the explicitly enabled development code as a normal Better Auth challenge.
export async function handleMasterOtp(ctx) {
  const otp = ctx.body?.otp ?? ctx.body?.code;
  let identifier;
  if (ctx.path === "/phone-number/verify") {
    const phoneNumber = ctx.body?.phoneNumber;
    if (!/^\+91[6-9]\d{9}$/.test(phoneNumber) || !isMasterOtpMatch(otp, phoneNumber)) return;
    identifier = `phone-number-otp-${phoneNumber}`;
  } else if (ctx.path === "/sign-in/email-otp") {
    const email = ctx.body?.email;
    if (typeof email !== "string" || !isMasterOtpMatch(otp, email)) return;
    identifier = `sign-in-otp-${email.toLowerCase()}`;
  } else if (ctx.path === "/email-otp/change-email") {
    const email = ctx.body?.newEmail;
    if (typeof email !== "string" || !isMasterOtpMatch(otp, email)) return;
    const session = await getSessionFromCtx(ctx);
    if (!session?.user?.id) return;
    identifier = `change-email-otp-${session.user.id}:${email.toLowerCase()}`;
  } else {
    return;
  }

  const adapter = ctx.context.internalAdapter;
  const challenge = { value: `${otp}:0`, expiresAt: new Date(Date.now() + 5 * 60_000) };
  const existing = await adapter.updateVerificationByIdentifier(identifier, challenge);
  if (!existing) await adapter.createVerificationValue({ identifier, ...challenge });
}
