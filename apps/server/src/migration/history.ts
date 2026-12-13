import type { MigrationIdentity } from './catalog.js';

// Immutable, ordered ledger entries replaced by 0053_baseline.sql. These identities
// are used only for comparison. Never insert them into an installed database.
const original = [
  ['baseline', 'cdd628eb8989968f34ed4ab9a154bb3ad049c735bb0ccfc9356212cdfc139231'],
  [
    'ledger_configuration_version',
    'aa2496724dcc8a4baa06b33f197b47915d2a44c4db1a0f391c50c87a331032eb',
  ],
  [
    'bank_credential_revocation',
    'ffa6a97b6e2bc2f8e95150946091a5fb17ba727bff1ddae2482707bb3dc0e605',
  ],
  ['bank_workflow', '3a11d0a8a87b59350683da5ed704540708b7f3d18eb415a45d43df0f9f30b687'],
  ['bank_settings_result', 'bca96f1204afdf4f41791333ac404c7b4dd3647006934578e940e8ba31034df2'],
  ['debt_deletion', '5ae53b8a6800136384fb07222352be584dcacebfcd6c3c5e86c79f07bbd8453f'],
  ['federated_accounts', 'c4c0425be1aa9407683bb781f5a7f127d2c865afe89ea40b286fea047355d1f2'],
  ['operator_monitoring', '4db675b80a1b627a11cfbc78aaf65d40a0fb137be4b03963333e4d8649d12787'],
  ['ai_connections', '3e7ebcee464e7518fcf69c5f8cb719f5d37f7d2bae0c5635315c3dad5118fae8'],
  ['mcp_api', '4f3bd27ac1b7c55942449831ffac8496161d520ba0958c2441cb75dbe0fd4b04'],
  ['default_categories', '7681ecfcee5a6ca96f35f934ce561f811bd89efc9ffb0338388f4b11708efbc6'],
  ['account_billing', '5a1488fd1d8e11da30dcaeb974dce32ebf799c4693f663950b4209ec651905be'],
  ['space_invitations', 'b69985987b9925cf37e1d18a0001c7eea1e58faecccb8c46bc402212035ca4b6'],
  [
    'bank_credential_revocation_result',
    '6e3980bb35c4c90cbb3e4c27e300f126fcdff40ba01b059a4368fbe89d764320',
  ],
  ['mcp_preview_completion', 'ea3eaaaec14553323597332fe2a8f822ae1fff358ebc1875d9e791d21555dd3b'],
  ['bank_history_links', 'ceb17fba9ab21d7c4b428903c09fa2f24c2b52a6d5a85658bd4788f8e5f42728'],
  ['crypto_connections', 'f34134dbd3dbaee26d7812583a073672b851bba3558f4ed70f9fe8b4edf28462'],
  ['account_deletion', 'a18ada067b3ffc6324085edfcd6542a6e425a6b0ae5939c94c52deb27bbbb446'],
  ['category_tree', '6d78607ddc01212031335f77f9f10d9d311fbe4876bedd573f22f438ca63bebe'],
  ['operator_plugin_access', '743dab0ee4e29a56cc9da5842b3b82fd7db8b8fdb9ebe3f0dc2f6109fcfe930a'],
  ['import_draft_origin', 'ef6f2d2e18977de47184345ae48925a4a2531faf8bd090741c1e06abc8570d00'],
  [
    'session_authenticated_ownership_transfer',
    '2fcfe2614854596da86e0d062ef7ca4fd6ee2dc215b60d0eebb249b403c641bb',
  ],
  [
    'account_comments_report_presets',
    'd635373848eb6466008dd297ed4b640e43ab8ef43867bde27b94d2e43c764e2f',
  ],
  ['scheduled_transfers', '2a5eff27abd0584e8f00cef0442dbad956073f02a7681042a6a804077618fb5e'],
  [
    'deferred_space_asset_provisioning',
    'eb59416ab5e261514f1927bce61dcea3f05ea686fee2c583cdacd8bd2a0806ff',
  ],
  ['account_erasure_controls', '090a733190da7207581b7abaf3181ade7d9138e9995993ed0c40a698a4817065'],
  ['operation_merchant', '077b9cddd525a8fdb247aa6dc10a69ddb96de7d57b1cc17a752412c6b373be38'],
  ['opening_balance_revisions', 'b2ef5357292f8366b0102c30b977bf056f3735b6f560b5f5202e220b33ea8f1b'],
  ['import_sessions', 'c389a2a05fe8a804c525609f433026c8a84824e6144e951b7bf22ac5c0e86f40'],
  ['self_hosted_mcp', '718b909d33fe5fe23e0c74b07f38e6ff835375c2d3cd0f5815c3fec27580fccb'],
  ['unused_account_correction', '6096248839ab77390fd69e811da55ff6abeebd3e2434ab49a58139cf4346813a'],
  ['same_asset_transfer_fees', 'dae772371f5301a251d5802e2121159bfc2cf7f045075879389cf784434c71cb'],
  [
    'crypto_connection_deletion',
    '74afa850359b31b9107dcb463afb9b68bdf85324ffa988e48f1de79af79f86c1',
  ],
  ['crypto_journal_import', '6f254288560671465a32f443aece1cfbc2f8f2b4ba4c47ecdd36a2118997657f'],
  ['crypto_sender_lookup', '26adddc1dd5d9b554a389cd68d9b26c8d565043f28870d9d6c5720c7079eea51'],
  ['server_integrations', 'ac99766205ba586d8b1e1666e42f6c76dac6b19eeafd4b99364e0016a8d5777e'],
  ['shared_market_rates', 'f642d02ac8165c71f850e2f8de1088ff1e4249b957254994f188743f2f007ca3'],
  ['account_appearance', 'b20d95074083f48f290b7b769983b81544d884e41e12992e16e8f4e6be7a0109'],
  ['integration_review', '7093b1229ec915139f48f11d10adaa6dfc47c58e8c867d01d3c858f1906ecff1'],
  ['operator_statistics', '3ddb8042d3954933d1cde9a748dd6cf6b7fe997a0fdda806aa9a7892ea5b1ea7'],
  ['category_icons', '19a56a475b4620cd617f2d33a266611a79ca2ebc43e3cd0aa3c92bfde8afd046'],
  ['space_member_revocation', 'cee6a57563d6758342a2541646a0097f1ab2bd0f74e47549728df5934f3fc357'],
  ['space_subscriptions', 'e5c6d66d2dacb90e90749f9c6f6d4dd3da39b40fb9523b7ea045ebba53eefd32'],
  ['checkout_locale', 'aadb25da42a1f98262adc85ff724ce41d6e60c4e60261cc208cf33c6fa2dcb44'],
  ['mcp_batch_preview', '06683d1322c727707ac6820bf2e87023db85d5c7e84e2a5f9c4ea7e0f72f31c2'],
  ['import_identity_keys', 'f7602c3702915d8e28a4706dbdc01925e61020f90e1c656f1df6e1d5b658a801'],
  ['ledger_read_projections', 'bca0b2e99f420920d7a06534fa6da36cd998e3069ca32c5df1bbe7c744d643e2'],
  ['property_objects', '354daf12be1635280c1d456da3112208296dba6a6c49c54fd53f2b62de1040b1'],
  ['direct_service_accounts', 'd490ecf9be0c0e741b5517827f70fa6c04f84b8890cb742f1044938aefe1dc7c'],
  ['property_owners', 'e92e1ce2225b324895dcf61f5ca31a80e6c542f1e89e88c37724d4cc8c59cafa'],
  ['ai_connection_duration', 'dc1ed2209680fda05c9b1973751e2ba0c601e6bda900d62eee1de0aea267289a'],
  ['display_preferences', '2d35688ae8c2d180bd4257e7d6e2ff8599860c6e1280e7816e7ab2d6507281cb'],
  ['crypto_review_oauth_audit', 'a28b07fae70c1c48b0a20fc969d6c61d1e655679bbc3a3013f56ee71f7f41980'],
] as const;

export const ORIGINAL_HISTORY: readonly MigrationIdentity[] = original.map(
  ([name, checksum], index) => ({ version: index + 1, name, checksum }),
);
