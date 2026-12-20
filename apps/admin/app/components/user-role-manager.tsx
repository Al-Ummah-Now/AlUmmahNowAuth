import { useState } from "react";
import { useFetcher, useSearchParams } from "react-router";
import { X, Plus, Loader2 } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "./ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "./ui/select";
import { Button } from "./ui/button";
import { UserRoleBadge } from "./user-role-badge";
import { ConfirmDialog } from "./confirm-dialog";
import { confirmCopy, dirOf, langOf } from "../lib/confirm-copy";
import { pagesCopy } from "../lib/pages-copy";
import { mayGive, roleRank, type RoleRank } from "../../../../packages/ui/src/role-rank.ts";

interface UserRoleManagerProps {
  userId: string;
  userEmail: string;
  currentRoles: Array<{ id: string; name: string }>;
  allRoles: Array<{ id: string; name: string; is_system: boolean }>;
  /** The signed-in admin's rank: only roles they may give or take can be changed */
  rank: RoleRank;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onRoleAssigned?: () => void;
  onRoleRemoved?: () => void;
}

/**
 * Dialog component for managing a user's role assignments
 * Allows adding and removing roles with real-time API updates
 */
export function UserRoleManager({
  userId,
  userEmail,
  currentRoles,
  allRoles,
  rank,
  open,
  onOpenChange,
  onRoleAssigned,
  onRoleRemoved,
}: UserRoleManagerProps) {
  const [selectedRoleId, setSelectedRoleId] = useState<string>("");
  const [loadingAction, setLoadingAction] = useState<string | null>(null);
  const [searchParams] = useSearchParams();
  const lang = langOf(searchParams);
  const copy = confirmCopy(lang);
  const t = pagesCopy(lang).roleManager;
  const [roleToRemove, setRoleToRemove] = useState<{ id: string; name: string } | null>(null);

  const assignFetcher = useFetcher();
  const removeFetcher = useFetcher();

  // Filter out already assigned roles from the dropdown
  const currentRoleIds = new Set(currentRoles.map((r) => r.id));
  const availableRoles = allRoles.filter((role) => !currentRoleIds.has(role.id) && mayGive(rank, roleRank(role)));

  const handleAddRole = async () => {
    if (!selectedRoleId) return;

    setLoadingAction(`add-${selectedRoleId}`);

    // Submit via fetcher to the appropriate action route
    assignFetcher.submit(
      {
        intent: "assignRole",
        userId,
        roleId: selectedRoleId,
      },
      {
        method: "POST",
        action: "/users",
      }
    );

    // Reset selection after submission
    setSelectedRoleId("");
    setLoadingAction(null);

    if (onRoleAssigned) {
      onRoleAssigned();
    }
  };

  const handleRemoveRole = async (roleId: string) => {
    setLoadingAction(`remove-${roleId}`);

    // Submit via fetcher to the appropriate action route
    removeFetcher.submit(
      {
        intent: "removeRole",
        userId,
        roleId,
      },
      {
        method: "POST",
        action: "/users",
      }
    );

    setLoadingAction(null);

    if (onRoleRemoved) {
      onRoleRemoved();
    }
  };

  const isLoading = assignFetcher.state !== "idle" || removeFetcher.state !== "idle";

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[500px]" dir={dirOf(lang)} lang={lang}>
        <DialogHeader>
          <DialogTitle>{t.title(userEmail)}</DialogTitle>
          <DialogDescription>{t.intro}</DialogDescription>
        </DialogHeader>

        <div className="space-y-6">
          {/* Current Roles Section */}
          <div>
            <h3 className="text-sm font-semibold mb-3">{t.current}</h3>
            {currentRoles.length === 0 ? (
              <p className="text-sm text-[var(--color-muted-foreground)]">{t.none}</p>
            ) : (
              <div className="space-y-2">
                {currentRoles.map((role) => (
                  <div
                    key={role.id}
                    className="flex items-center justify-between gap-3 p-3 rounded-lg border border-[var(--color-border)] bg-[var(--color-card)]"
                  >
                    <UserRoleBadge role={role.name} lang={lang} />
                    {mayGive(rank, roleRank(role)) && (
                      <Button
                        variant="ghost"
                        size="icon"
                        onClick={() => setRoleToRemove(role)}
                        disabled={isLoading || loadingAction === `remove-${role.id}`}
                        className="h-8 w-8"
                      >
                        {loadingAction === `remove-${role.id}` ? (
                          <Loader2 className="h-4 w-4 animate-spin" />
                        ) : (
                          <X className="h-4 w-4" />
                        )}
                        <span className="sr-only">{t.remove(role.name)}</span>
                      </Button>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Add Role Section */}
          <div>
            <h3 className="text-sm font-semibold mb-3">{t.add}</h3>
            {availableRoles.length === 0 ? (
              <p className="text-sm text-[var(--color-muted-foreground)]">{t.allAssigned}</p>
            ) : (
              <div className="flex gap-2">
                <Select
                  value={selectedRoleId}
                  onValueChange={setSelectedRoleId}
                  disabled={isLoading}
                  dir={dirOf(lang)}
                >
                  <SelectTrigger className="flex-1">
                    <SelectValue placeholder={t.select} />
                  </SelectTrigger>
                  <SelectContent>
                    {availableRoles.map((role) => (
                      <SelectItem key={role.id} value={role.id}>
                        <span className="flex items-center gap-2">
                          {role.name}
                          {role.is_system && (
                            <span className="text-xs text-[var(--color-muted-foreground)]">
                              {t.system}
                            </span>
                          )}
                        </span>
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Button
                  onClick={handleAddRole}
                  disabled={!selectedRoleId || isLoading}
                  className="shrink-0"
                >
                  {loadingAction?.startsWith("add-") ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Plus className="h-4 w-4" />
                  )}
                  {t.addButton}
                </Button>
              </div>
            )}
          </div>
        </div>
        <ConfirmDialog
          open={!!roleToRemove}
          cancelLabel={copy.cancel}
          onCancel={() => setRoleToRemove(null)}
          title={copy.removeRole.title}
          description={roleToRemove ? copy.removeRole.body(userEmail, roleToRemove.name) : ""}
          confirmLabel={copy.removeRole.confirm}
          dir={dirOf(lang)}
          lang={lang}
          onConfirm={() => {
            if (roleToRemove) handleRemoveRole(roleToRemove.id);
            setRoleToRemove(null);
          }}
        />
      </DialogContent>
    </Dialog>
  );
}
