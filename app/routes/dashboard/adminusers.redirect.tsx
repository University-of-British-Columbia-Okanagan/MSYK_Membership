import { redirect } from "react-router";

// The old All Users page sent every user's full row to the browser and is gone.
// Its URL still works for bookmarks; Admin Settings checks the admin role.
export function loader() {
  return redirect("/dashboard/admin/settings?tab=users");
}
