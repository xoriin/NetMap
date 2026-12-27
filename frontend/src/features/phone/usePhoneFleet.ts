import { useEffect, useMemo } from "react";
import { api } from "../../api/client";
import { useApiQuery } from "../../hooks/useApiQuery";

/** Monitoring results and groups for the phone screens, refreshed every 30 seconds. */
export function usePhoneFleet(accessToken: string) {
  const fleet = useApiQuery(() => api.listMonitoringDevices(accessToken), [accessToken], { rememberAs: "phone.devices" });
  const groupsQuery = useApiQuery(() => api.topologyGroups(accessToken), [accessToken], { rememberAs: "topology.groups" });
  const { reload } = fleet;
  useEffect(() => {
    const id = window.setInterval(() => void reload({ silent: true }), 30_000);
    return () => window.clearInterval(id);
  }, [reload]);
  const summaries = useMemo(() => new Map((fleet.data ?? []).map((row) => [row.device_id, row])), [fleet.data]);
  return { summaries, groups: groupsQuery.data ?? [], groupsLoading: groupsQuery.isLoading && !groupsQuery.data, reloadGroups: groupsQuery.reload };
}
