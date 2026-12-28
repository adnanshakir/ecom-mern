import { customerView, resolveCustomerProfile } from "../services/customerIdentity.js";

export async function enrichCustomerSessionResponse(ctx) {
  // Internal API consumers resolve the profile themselves; enrich only public HTTP responses.
  if (!ctx.request) return;
  const response = ctx.context.returned;
  if (!response?.user && !Array.isArray(response)) {
    return;
  }
  const publicSession = ({ id, createdAt, updatedAt, expiresAt }) => ({
    id,
    createdAt,
    updatedAt,
    expiresAt,
  });
  if (ctx.path === "/list-sessions" && Array.isArray(response)) return response.map(publicSession);
  if (!response.user) return;

  const profile = await resolveCustomerProfile(response.user.id);
  const { token: _token, session, ...data } = response;

  return {
    ...data,
    ...(session && { session: publicSession(session) }),
    user: customerView(response.user, profile),
  };
}
