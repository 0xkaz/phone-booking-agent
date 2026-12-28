/** The OAuth client registered with Google, for login and for calendars. */
export interface OAuthClient {
  id: string;
  secret: string;
}

/** Shared by several services. A login must only ask who somebody is. */
export async function oauthClient(env: Env): Promise<OAuthClient> {
  const [id, secret] = await Promise.all([env.SHARED_GOOGLE_CLIENT_ID.get(), env.SHARED_GOOGLE_CLIENT_SECRET.get()]);
  return { id, secret };
}
