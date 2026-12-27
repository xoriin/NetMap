import { api, type SubnetPayload } from "../../api/client";

export async function saveSubnet(accessToken: string, id: number | null, payload: SubnetPayload, createVlanGroup: boolean) {
  if (id !== null) {
    await api.updateSubnet(accessToken, id, payload);
    return;
  }
  await api.createSubnet(accessToken, payload);
  if (!createVlanGroup) return;
  try {
    await api.createTopologyGroup(accessToken, {
      name: payload.name,
      display_name: null,
      vlan_id: payload.vlan_id ?? null,
      ip_range: payload.cidr,
      gateway: payload.gateway ?? null,
      description: payload.description ?? null,
    });
  } catch { /* skip silently if group already exists */ }
}
