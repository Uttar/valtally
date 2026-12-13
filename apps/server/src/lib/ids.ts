// Boundary brands distinguish identifier kinds; they do not validate or authorize values.
declare const ID_KIND: unique symbol;
type Id<Kind extends string> = string & { readonly [ID_KIND]: Kind };

export type UserId = Id<'UserId'>;
export type SpaceId = Id<'SpaceId'>;
export type AccountId = Id<'AccountId'>;

export const UserId = (value: string): UserId => value as UserId;
export const SpaceId = (value: string): SpaceId => value as SpaceId;
export const AccountId = (value: string): AccountId => value as AccountId;
