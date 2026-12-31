////
import type { Role, Permission } from "@shared/permissions";
import type { Store } from "../db/store";

export interface SessionUser {
  id: string;
  username: string;
  full_name: string;
  role: Role;
  avatar?: string | null;
  must_change_password: boolean;
}
export interface Ctx {
  store: Store;
  user: SessionUser;
  perms: Set<Permission>;
}
