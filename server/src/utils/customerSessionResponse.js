import CustomerProfile from "../models/customer/customer.model.js";

export async function enrichCustomerSessionResponse(ctx) {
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

  const profile = await CustomerProfile.findOne({ authUserId: response.user.id }).lean();
  const { emailVerified: _emailVerified, ...user } = response.user;
  const { token: _token, session, ...data } = response;

  return {
    ...data,
    ...(session && { session: publicSession(session) }),
    user: {
      ...user,
      email: profile?.contactEmail ?? user.email,
      addresses: profile?.addresses ?? [],
    },
  };
}
