export type HouseDeleteRejectReason =
  | "not_house_player"
  | "not_found"
  | "role_in_use"
  | "approved_other_user";

export class HouseDeleteRejected extends Error {
  constructor(readonly reason: HouseDeleteRejectReason) {
    super(reason);
  }
}
