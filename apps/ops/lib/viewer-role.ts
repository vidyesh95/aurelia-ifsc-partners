import { getViewer } from "./auth";
import { hasRole, type Role } from "./auth-core";

/**
 * For pages: the signed-in viewer's role check without throwing. Layout already guarantees an
 * authenticated member; this only decides between content and a polite "no access" message.
 * Data functions still enforce the role themselves.
 */
export async function viewerHas(minRole: Role): Promise<boolean> {
  const viewer = await getViewer();
  return viewer !== null && hasRole(viewer.role, minRole);
}
