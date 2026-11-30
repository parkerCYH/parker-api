export type HouseDeleteRejectReason =
  | "not_house_player"
  | "fixed_account"
  | "not_found"
  | "shared_cat"
  | "shared_data"
  | "role_in_use"
  | "approved_other_user";

export class HouseDeleteRejected extends Error {
  constructor(readonly reason: HouseDeleteRejectReason) {
    super(reason);
  }
}
