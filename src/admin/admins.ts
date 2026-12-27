/** Addresses of the people who manage every shop, in lower case. Without the list, nobody is an admin. */
export async function adminEmails(env: Env): Promise<Set<string>> {
  try {
    const list = await env.ADMIN_EMAILS.get();
    return new Set(list.toLowerCase().split(/[\s,;]+/).filter(Boolean));
  } catch (error) {
    console.error("could not read the list of admins", error);
    return new Set();
  }
}
