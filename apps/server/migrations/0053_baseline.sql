-- Fresh installation at schema version 53. Provision the roles and public schema
-- first. The migration runner records this file in the same transaction as the DDL.
-- Use a new numbered migration for every change after this baseline.

-- Token scope validation used by the personal access token table

CREATE FUNCTION public.valtally_pat_scopes_valid(candidate text[]) RETURNS boolean
    LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
    AS $$
        SELECT cardinality(candidate) BETWEEN 1 AND 12
           AND candidate <@ ARRAY[
               'space:read',
               'accounts:read',
               'accounts:write',
               'transactions:read',
               'transactions:write',
               'configuration:read',
               'configuration:write',
               'imports:read',
               'imports:stage',
               'imports:commit', 'budgets:read', 'budgets:write'
           ]::text[]
           AND cardinality(candidate) = (
               SELECT count(DISTINCT scope)::integer FROM unnest(candidate) AS scope
           )
    $$;

-- Tables and local constraints

CREATE TABLE public.account_billing (
    user_id uuid NOT NULL,
    price_id text NOT NULL,
    customer_attempt uuid DEFAULT gen_random_uuid() NOT NULL,
    created_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    customer_id text,
    checkout_attempt uuid,
    checkout_started_at timestamp with time zone,
    checkout_id text,
    subscription_id text,
    status text DEFAULT 'none'::text NOT NULL,
    paid_until timestamp with time zone,
    cancel_at_period_end boolean DEFAULT false NOT NULL,
    updated_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    checkout_locale text,
    CONSTRAINT account_billing_check CHECK (((checkout_attempt IS NULL) = (checkout_started_at IS NULL))),
    CONSTRAINT account_billing_check1 CHECK (((checkout_id IS NULL) OR (checkout_attempt IS NOT NULL))),
    CONSTRAINT account_billing_check2 CHECK (((paid_until IS NULL) OR (status = 'active'::text))),
    CONSTRAINT account_billing_checkout_locale_check CHECK ((checkout_locale = ANY (ARRAY['en'::text, 'ru'::text, 'fr'::text]))),
    CONSTRAINT account_billing_status_check CHECK ((status = ANY (ARRAY['none'::text, 'active'::text, 'past_due'::text, 'canceled'::text, 'incomplete'::text, 'unpaid'::text])))
);

ALTER TABLE ONLY public.account_billing FORCE ROW LEVEL SECURITY;

CREATE TABLE public.account_billing_events (
    user_id uuid NOT NULL,
    event_id text NOT NULL,
    event_type text NOT NULL,
    schema_version integer DEFAULT 1 NOT NULL,
    status text NOT NULL,
    paid_until timestamp with time zone,
    created_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    CONSTRAINT account_billing_events_event_id_check CHECK (((length(event_id) >= 1) AND (length(event_id) <= 255))),
    CONSTRAINT account_billing_events_event_type_check CHECK ((event_type = ANY (ARRAY['customer.created'::text, 'checkout.created'::text, 'subscription.observed'::text]))),
    CONSTRAINT account_billing_events_schema_version_check CHECK ((schema_version = 1))
);

ALTER TABLE ONLY public.account_billing_events FORCE ROW LEVEL SECURITY;

CREATE TABLE public.account_billing_mappings (
    user_id uuid NOT NULL,
    kind text NOT NULL,
    target_space_id uuid NOT NULL,
    attempt uuid DEFAULT gen_random_uuid() NOT NULL,
    completed_at timestamp with time zone,
    CONSTRAINT account_billing_mappings_kind_check CHECK ((kind = ANY (ARRAY['subscription'::text, 'complimentary'::text])))
);

ALTER TABLE ONLY public.account_billing_mappings FORCE ROW LEVEL SECURITY;

CREATE TABLE public.account_deletion_jobs (
    user_id uuid NOT NULL,
    issuer text,
    subject text,
    customer_id text,
    requested_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    completed_at timestamp with time zone,
    billing_customers text[] DEFAULT '{}'::text[] NOT NULL,
    CONSTRAINT account_deletion_jobs_check CHECK (((issuer IS NULL) = (subject IS NULL))),
    CONSTRAINT account_deletion_jobs_pending_check CHECK (((completed_at IS NULL) = ((subject IS NOT NULL) OR (customer_id IS NOT NULL) OR (cardinality(billing_customers) > 0))))
);

ALTER TABLE ONLY public.account_deletion_jobs FORCE ROW LEVEL SECURITY;

CREATE TABLE public.account_owners (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    financial_space_id uuid NOT NULL,
    account_id uuid NOT NULL,
    person_id uuid NOT NULL
);

ALTER TABLE ONLY public.account_owners FORCE ROW LEVEL SECURITY;

CREATE TABLE public.account_plugin_grants (
    user_id uuid NOT NULL,
    plugin_id text NOT NULL,
    allowed boolean NOT NULL,
    version integer DEFAULT 1 NOT NULL,
    CONSTRAINT account_plugin_grants_plugin_id_check CHECK ((plugin_id ~ '^[a-z][a-z0-9-]{0,63}$'::text)),
    CONSTRAINT account_plugin_grants_version_check CHECK ((version > 0))
);

ALTER TABLE ONLY public.account_plugin_grants FORCE ROW LEVEL SECURITY;

CREATE TABLE public.account_pro_grants (
    user_id uuid NOT NULL,
    enabled boolean NOT NULL,
    version integer DEFAULT 1 NOT NULL,
    expires_at timestamp with time zone,
    CONSTRAINT account_pro_grants_version_check CHECK ((version > 0))
);

ALTER TABLE ONLY public.account_pro_grants FORCE ROW LEVEL SECURITY;

CREATE TABLE public.accounts (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    financial_space_id uuid NOT NULL,
    name text NOT NULL,
    account_type text NOT NULL,
    accounting_role text NOT NULL,
    asset_policy text NOT NULL,
    asset_id uuid NOT NULL,
    version integer DEFAULT 1 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    visibility text DEFAULT 'user'::text NOT NULL,
    system_asset_id uuid GENERATED ALWAYS AS (
CASE
    WHEN (visibility = 'system'::text) THEN asset_id
    ELSE NULL::uuid
END) STORED,
    system_purpose text,
    opening_equity_asset_id uuid GENERATED ALWAYS AS (
CASE
    WHEN (system_purpose = 'opening_equity'::text) THEN asset_id
    ELSE NULL::uuid
END) STORED,
    trading_asset_id uuid GENERATED ALWAYS AS (
CASE
    WHEN (system_purpose = 'trading'::text) THEN asset_id
    ELSE NULL::uuid
END) STORED,
    archived_at timestamp with time zone,
    group_name text,
    favorite boolean DEFAULT false NOT NULL,
    wallet_id uuid,
    account_group text,
    comment text,
    deleted_at timestamp with time zone,
    service_id uuid,
    CONSTRAINT account_archive_visibility CHECK (((archived_at IS NULL) OR (visibility = 'user'::text))),
    CONSTRAINT account_organization_visibility CHECK (((visibility = 'user'::text) OR ((group_name IS NULL) AND (NOT favorite)))),
    CONSTRAINT account_service_placement CHECK (((service_id IS NULL) OR ((wallet_id IS NULL) AND (visibility = 'user'::text) AND (deleted_at IS NULL)))),
    CONSTRAINT account_wallet_visibility CHECK (((wallet_id IS NULL) OR (visibility = 'user'::text))),
    CONSTRAINT accounts_account_type_check CHECK ((account_type = ANY (ARRAY['generic'::text, 'cash'::text, 'bank'::text, 'system'::text]))),
    CONSTRAINT accounts_accounting_role_check CHECK ((accounting_role = ANY (ARRAY['asset'::text, 'liability'::text, 'equity'::text, 'income'::text, 'expense'::text]))),
    CONSTRAINT accounts_asset_policy_check CHECK ((asset_policy = 'single_asset'::text)),
    CONSTRAINT accounts_comment_check CHECK (((comment IS NULL) OR ((visibility = 'user'::text) AND (char_length(comment) <= 2000)))),
    CONSTRAINT accounts_deleted_state CHECK (((deleted_at IS NULL) OR ((visibility = 'user'::text) AND (archived_at IS NOT NULL) AND (wallet_id IS NULL)))),
    CONSTRAINT accounts_group_name_check CHECK (((group_name IS NULL) OR ((length(btrim(group_name)) > 0) AND (length(group_name) <= 80)))),
    CONSTRAINT accounts_group_role CHECK (((account_group IS NULL) OR ((visibility = 'user'::text) AND (((accounting_role = 'asset'::text) AND (account_group = ANY (ARRAY['money'::text, 'receivables'::text, 'investments'::text, 'property'::text]))) OR ((accounting_role = 'liability'::text) AND (account_group = 'liabilities'::text)))))),
    CONSTRAINT accounts_name_check CHECK (((length(name) >= 1) AND (length(name) <= 80) AND (btrim(name) <> ''::text))),
    CONSTRAINT accounts_type_role_check CHECK (
        (((visibility = 'user'::text) AND (system_purpose IS NULL) AND (((account_type = ANY (ARRAY['cash'::text, 'bank'::text])) AND (accounting_role = 'asset'::text))
        OR ((account_type = 'generic'::text) AND (accounting_role = ANY (ARRAY['asset'::text, 'liability'::text])))))
        OR ((visibility = 'system'::text)
            AND (system_purpose IS NOT NULL)
            AND (system_purpose = ANY (ARRAY['opening_equity'::text, 'category'::text, 'trading'::text]))
            AND (account_type = 'system'::text)
            AND (((system_purpose = 'opening_equity'::text)
            AND (accounting_role = 'equity'::text))
        OR ((system_purpose = 'category'::text) AND (accounting_role = ANY (ARRAY['income'::text, 'expense'::text])))
        OR ((system_purpose = 'trading'::text) AND (accounting_role = 'equity'::text)))))),
    CONSTRAINT accounts_version_check CHECK ((version > 0)),
    CONSTRAINT accounts_visibility_check CHECK ((visibility = ANY (ARRAY['user'::text, 'system'::text])))
);

ALTER TABLE ONLY public.accounts FORCE ROW LEVEL SECURITY;

CREATE TABLE public.ai_connection_events (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    financial_space_id uuid NOT NULL,
    connection_id uuid NOT NULL,
    actor_id uuid NOT NULL,
    action text NOT NULL,
    correlation_id uuid NOT NULL,
    created_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    CONSTRAINT ai_connection_events_action_check CHECK ((action = ANY (ARRAY['connected'::text, 'revoked'::text])))
);

ALTER TABLE ONLY public.ai_connection_events FORCE ROW LEVEL SECURITY;

CREATE TABLE public.ai_connections (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    financial_space_id uuid NOT NULL,
    actor_id uuid NOT NULL,
    client_id text NOT NULL,
    issuer text NOT NULL,
    can_write boolean DEFAULT false NOT NULL,
    created_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    expires_at timestamp with time zone DEFAULT (clock_timestamp() + '30 days'::interval),
    last_used_at timestamp with time zone,
    revoked_at timestamp with time zone,
    personal_access_token_id uuid,
    account_settings_write boolean DEFAULT false NOT NULL,
    CONSTRAINT ai_connection_pat_finite_expiry CHECK (((personal_access_token_id IS NULL) OR (expires_at IS NOT NULL))),
    CONSTRAINT ai_connections_check CHECK ((expires_at > created_at)),
    CONSTRAINT ai_connections_check1 CHECK (((NOT account_settings_write) OR (can_write AND (personal_access_token_id IS NULL)))),
    CONSTRAINT ai_connections_client_id_check CHECK ((client_id = ANY (ARRAY['valtally-chatgpt'::text, 'valtally-claude'::text, 'valtally-cli'::text]))),
    CONSTRAINT ai_connections_issuer_check CHECK (((length(issuer) >= 1) AND (length(issuer) <= 2048)))
);

ALTER TABLE ONLY public.ai_connections FORCE ROW LEVEL SECURITY;

CREATE TABLE public.assets (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    financial_space_id uuid NOT NULL,
    code text NOT NULL,
    kind text NOT NULL,
    decimal_places integer NOT NULL,
    display_precision integer NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    network text,
    contract_address text,
    display_name text,
    short_designation text,
    presentation_version integer DEFAULT 1 NOT NULL,
    rate_source text DEFAULT 'automatic'::text NOT NULL,
    rate_version integer DEFAULT 1 NOT NULL,
    manual_quote_asset_id uuid,
    manual_rate_atoms numeric(78,0),
    manual_rate_scale integer,
    manual_rate_at timestamp with time zone,
    historical_max_age_seconds integer,
    historical_policy_version integer DEFAULT 1 NOT NULL,
    CONSTRAINT assets_check CHECK (((historical_max_age_seconds > 0) AND (historical_max_age_seconds <=
CASE
    WHEN (kind = 'fiat'::text) THEN 604800
    ELSE 86400
END))),
    CONSTRAINT assets_code_check CHECK ((code ~ '^[A-Z][A-Z0-9]{2,11}$'::text)),
    CONSTRAINT assets_contract_format_check CHECK (((contract_address IS NULL) OR (contract_address ~ '^[A-Za-z0-9:._-]{1,128}$'::text))),
    CONSTRAINT assets_contract_has_network_check CHECK (((contract_address IS NULL) OR (network IS NOT NULL))),
    CONSTRAINT assets_crypto_identity_only_check CHECK (((kind = 'crypto'::text) OR ((network IS NULL) AND (contract_address IS NULL)))),
    CONSTRAINT assets_decimal_places_check CHECK (((decimal_places >= 0) AND (decimal_places <= 30))),
    CONSTRAINT assets_display_name_check CHECK (((display_name IS NULL) OR ((length(btrim(display_name)) > 0) AND (length(display_name) <= 120)))),
    CONSTRAINT assets_display_precision_check CHECK (((display_precision >= 0) AND (display_precision <= 30))),
    CONSTRAINT assets_display_precision_within_places CHECK ((display_precision <= decimal_places)),
    CONSTRAINT assets_historical_policy_version_check CHECK ((historical_policy_version > 0)),
    CONSTRAINT assets_kind_check CHECK ((kind = ANY (ARRAY['fiat'::text, 'crypto'::text]))),
    CONSTRAINT assets_manual_rate_shape CHECK (
        (((rate_source = 'manual'::text)
            AND (manual_quote_asset_id IS NOT NULL)
            AND (manual_quote_asset_id <> id)
            AND (manual_rate_atoms IS NOT NULL)
            AND (manual_rate_atoms > (0)::numeric)
            AND (manual_rate_scale IS NOT NULL)
            AND ((manual_rate_scale >= 0)
            AND (manual_rate_scale <= 30))
            AND (manual_rate_at IS NOT NULL))
        OR ((rate_source <> 'manual'::text) AND (manual_quote_asset_id IS NULL) AND (manual_rate_atoms IS NULL) AND (manual_rate_scale IS NULL) AND (manual_rate_at IS NULL)))),
    CONSTRAINT assets_network_format_check CHECK (((network IS NULL) OR (network ~ '^[a-z0-9][a-z0-9._-]{0,63}$'::text))),
    CONSTRAINT assets_presentation_version_check CHECK ((presentation_version > 0)),
    CONSTRAINT assets_rate_source_check CHECK ((rate_source = ANY (ARRAY['automatic'::text, 'frankfurter'::text, 'google'::text, 'coinbase'::text, 'manual'::text]))),
    CONSTRAINT assets_rate_version_check CHECK ((rate_version > 0)),
    CONSTRAINT assets_short_designation_check CHECK (((short_designation IS NULL) OR ((length(btrim(short_designation)) > 0) AND (length(short_designation) <= 24))))
);

ALTER TABLE ONLY public.assets FORCE ROW LEVEL SECURITY;

CREATE TABLE public.audit_events (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    financial_space_id uuid NOT NULL,
    actor_type text NOT NULL,
    actor_id uuid NOT NULL,
    action text NOT NULL,
    target_type text NOT NULL,
    target_id uuid NOT NULL,
    source text NOT NULL,
    correlation_id uuid NOT NULL,
    safe_metadata jsonb NOT NULL,
    occurred_at timestamp with time zone DEFAULT now() NOT NULL,
    account_target_id uuid GENERATED ALWAYS AS (
CASE
    WHEN (target_type = 'account'::text) THEN target_id
    ELSE NULL::uuid
END) STORED,
    personal_access_token_target_id uuid GENERATED ALWAYS AS (
CASE
    WHEN (target_type = 'personal_access_token'::text) THEN target_id
    ELSE NULL::uuid
END) STORED,
    authentication_mechanism text DEFAULT 'owner_session'::text NOT NULL,
    authentication_personal_access_token_id uuid,
    journal_entry_target_id uuid GENERATED ALWAYS AS (
CASE
    WHEN (target_type = 'journal_entry'::text) THEN target_id
    ELSE NULL::uuid
END) STORED,
    category_target_id uuid GENERATED ALWAYS AS (
CASE
    WHEN (target_type = 'category'::text) THEN target_id
    ELSE NULL::uuid
END) STORED,
    command_correlation_id uuid GENERATED ALWAYS AS (
CASE
    WHEN (target_type = ANY (ARRAY['account'::text, 'category'::text, 'tag'::text, 'journal_entry'::text])) THEN correlation_id
    ELSE NULL::uuid
END) STORED,
    tag_target_id uuid GENERATED ALWAYS AS (
CASE
    WHEN (target_type = 'tag'::text) THEN target_id
    ELSE NULL::uuid
END) STORED,
    asset_target_id uuid GENERATED ALWAYS AS (
CASE
    WHEN (target_type = 'asset'::text) THEN target_id
    ELSE NULL::uuid
END) STORED,
    asset_command_correlation_id uuid GENERATED ALWAYS AS (
CASE
    WHEN (target_type = 'asset'::text) THEN correlation_id
    ELSE NULL::uuid
END) STORED,
    service_target_id uuid GENERATED ALWAYS AS (
CASE
    WHEN (target_type = 'service'::text) THEN target_id
    ELSE NULL::uuid
END) STORED,
    wallet_target_id uuid GENERATED ALWAYS AS (
CASE
    WHEN (target_type = 'wallet'::text) THEN target_id
    ELSE NULL::uuid
END) STORED,
    wallet_reference_target_id uuid GENERATED ALWAYS AS (
CASE
    WHEN (target_type = 'wallet_reference'::text) THEN target_id
    ELSE NULL::uuid
END) STORED,
    service_provider_target_id uuid GENERATED ALWAYS AS (
CASE
    WHEN (target_type = 'service_provider'::text) THEN target_id
    ELSE NULL::uuid
END) STORED,
    person_target_id uuid GENERATED ALWAYS AS (
CASE
    WHEN (target_type = 'person'::text) THEN target_id
    ELSE NULL::uuid
END) STORED,
    transaction_field_target_id uuid GENERATED ALWAYS AS (
CASE
    WHEN (target_type = 'transaction_field'::text) THEN target_id
    ELSE NULL::uuid
END) STORED,
    bank_credential_target_id uuid GENERATED ALWAYS AS (
CASE
    WHEN (target_type = 'bank_provider_credential'::text) THEN target_id
    ELSE NULL::uuid
END) STORED,
    bank_authorization_ref_id uuid GENERATED ALWAYS AS (
CASE
    WHEN (target_type = 'bank_authorization'::text) THEN target_id
    ELSE NULL::uuid
END) STORED,
    bank_connection_ref_id uuid GENERATED ALWAYS AS (
CASE
    WHEN (target_type = 'bank_connection'::text) THEN target_id
    ELSE NULL::uuid
END) STORED,
    schedule_target_id uuid GENERATED ALWAYS AS (
CASE
    WHEN (target_type = 'schedule'::text) THEN target_id
    ELSE NULL::uuid
END) STORED,
    observation_target_id uuid GENERATED ALWAYS AS (
CASE
    WHEN (target_type = 'price_observation'::text) THEN target_id
    ELSE NULL::uuid
END) STORED,
    observation_correlation_id uuid GENERATED ALWAYS AS (
CASE
    WHEN (target_type = 'price_observation'::text) THEN correlation_id
    ELSE NULL::uuid
END) STORED,
    budget_target_id uuid GENERATED ALWAYS AS (
CASE
    WHEN (target_type = 'budget'::text) THEN target_id
    ELSE NULL::uuid
END) STORED,
    debt_target_id uuid GENERATED ALWAYS AS (
CASE
    WHEN (target_type = 'debt'::text) THEN target_id
    ELSE NULL::uuid
END) STORED,
    authentication_ai_connection_id uuid,
    crypto_connection_target_id uuid GENERATED ALWAYS AS (
CASE
    WHEN (target_type = 'crypto_connection'::text) THEN target_id
    ELSE NULL::uuid
END) STORED,
    property_object_target_id uuid GENERATED ALWAYS AS (
CASE
    WHEN (target_type = 'property_object'::text) THEN target_id
    ELSE NULL::uuid
END) STORED,
    CONSTRAINT audit_events_action_check CHECK (
        (((action = 'person.updated'::text) AND (target_type = 'person'::text))
        OR ((action = 'transaction_field.updated'::text) AND (target_type = 'transaction_field'::text))
        OR ((action = 'space.reporting_currency_updated'::text) AND (target_type = 'financial_space'::text) AND (target_id = financial_space_id))
        OR ((action = 'service_provider.updated'::text) AND (target_type = 'service_provider'::text))
        OR ((action = ANY (ARRAY['account.created'::text, 'account.archived'::text, 'account.unarchived'::text, 'account.organization_updated'::text, 'account.wallet_updated'::text]))
            AND (target_type = 'account'::text))
        OR ((action = 'service.updated'::text) AND (target_type = 'service'::text))
        OR ((action = 'wallet.updated'::text) AND (target_type = 'wallet'::text))
        OR ((action = 'wallet_reference.updated'::text) AND (target_type = 'wallet_reference'::text))
        OR ((action = 'asset.presentation_updated'::text) AND (target_type = 'asset'::text))
        OR ((action = ANY (ARRAY['category.created'::text, 'category.updated'::text])) AND (target_type = 'category'::text))
        OR ((action = ANY (ARRAY['tag.created'::text, 'tag.updated'::text])) AND (target_type = 'tag'::text))
        OR ((action = ANY (ARRAY['journal_entry.created'::text, 'journal_entry.edited'::text, 'journal_entry.deleted'::text, 'journal_entry.restored'::text]))
            AND (target_type = 'journal_entry'::text))
        OR ((action = ANY (ARRAY['personal_access_token.issued'::text, 'personal_access_token.revoked'::text])) AND (target_type = 'personal_access_token'::text))
        OR ((action = 'bank_provider_credential.created'::text) AND (target_type = 'bank_provider_credential'::text))
        OR (((action = 'bank_authorization.created'::text) AND (target_type = 'bank_authorization'::text))
        OR ((action = ANY (ARRAY['bank_connection.created'::text, 'bank_connection.balances_updated'::text])) AND (target_type = 'bank_connection'::text)))
        OR ((action = 'bank_connection.history_updated'::text) AND (target_type = 'bank_connection'::text))
        OR ((action = 'asset.rate_updated'::text) AND (target_type = 'asset'::text))
        OR ((action = 'budget.updated'::text) AND (target_type = 'budget'::text))
        OR ((action = 'debt.updated'::text) AND (target_type = 'debt'::text))
        OR ((action = 'schedule.updated'::text) AND (target_type = 'schedule'::text))
        OR (((action = 'price_observation.created'::text) AND (target_type = 'price_observation'::text))
        OR ((action = 'asset.historical_policy_updated'::text) AND (target_type = 'asset'::text)))
        OR ((action = 'bank_provider_credential.revoked'::text) AND (target_type = 'bank_provider_credential'::text))
        OR ((action = 'bank_connection.configured'::text) AND (target_type = 'bank_connection'::text))
        OR ((action = 'debt.deleted'::text) AND (target_type = 'debt'::text))
        OR ((action = ANY (ARRAY['crypto_connection.created'::text, 'crypto_connection.revoked'::text])) AND (target_type = 'crypto_connection'::text))
        OR ((action = 'account.deleted'::text) AND (target_type = 'account'::text))
        OR ((action = ANY (ARRAY['crypto_connection.configured'::text, 'crypto_connection.reviewed'::text])) AND (target_type = 'crypto_connection'::text))
        OR ((action = ANY (ARRAY['property_object.created'::text, 'property_object.valued'::text])) AND (target_type = 'property_object'::text))
        OR ((action = 'property_object.owners_updated'::text) AND (target_type = 'property_object'::text)))),
    CONSTRAINT audit_events_actor_type_check CHECK ((actor_type = 'user'::text)),
    CONSTRAINT audit_events_authentication_check CHECK (
        (((authentication_ai_connection_id IS NULL) AND (((((authentication_mechanism = 'owner_session'::text) AND (authentication_personal_access_token_id IS NULL))
        OR ((authentication_mechanism = 'personal_access_token'::text)
            AND (authentication_personal_access_token_id IS NOT NULL)
            AND (action = ANY (ARRAY['person.updated'::text,
                'transaction_field.updated'::text,
                'service_provider.updated'::text,
                'service.updated'::text,
                'wallet.updated'::text,
                'wallet_reference.updated'::text,
                'account.created'::text,
                'account.archived'::text,
                'account.unarchived'::text,
                'account.organization_updated'::text,
                'account.wallet_updated'::text,
                'asset.presentation_updated'::text,
                'category.created'::text,
                'category.updated'::text,
                'tag.created'::text,
                'tag.updated'::text,
                'journal_entry.created'::text,
                'journal_entry.edited'::text,
                'journal_entry.deleted'::text,
                'journal_entry.restored'::text]))))
            AND (source = 'api'::text))
        OR ((authentication_mechanism = 'local_console'::text)
            AND (source = 'local_console'::text)
            AND (authentication_personal_access_token_id IS NULL)
            AND (target_type = 'personal_access_token'::text)
            AND (action = ANY (ARRAY['personal_access_token.issued'::text, 'personal_access_token.revoked'::text])))
        OR ((action = 'asset.rate_updated'::text)
            AND (source = 'api'::text)
            AND (authentication_mechanism = 'personal_access_token'::text)
            AND (authentication_personal_access_token_id IS NOT NULL))
        OR ((action = 'budget.updated'::text)
            AND (source = 'api'::text)
            AND (authentication_mechanism = 'personal_access_token'::text)
            AND (authentication_personal_access_token_id IS NOT NULL))
        OR ((action = 'debt.updated'::text)
            AND (source = 'api'::text)
            AND (authentication_mechanism = 'personal_access_token'::text)
            AND (authentication_personal_access_token_id IS NOT NULL))
        OR (((action = 'schedule.updated'::text)
            AND (source = 'api'::text)
            AND (authentication_mechanism = 'personal_access_token'::text)
            AND (authentication_personal_access_token_id IS NOT NULL))
        OR ((action = ANY (ARRAY['schedule.updated'::text, 'journal_entry.created'::text]))
            AND (source = 'api'::text)
            AND (authentication_mechanism = 'scheduled'::text)
            AND (authentication_personal_access_token_id IS NULL)))
        OR ((action = ANY (ARRAY['price_observation.created'::text, 'asset.historical_policy_updated'::text]))
            AND (source = 'api'::text)
            AND (authentication_mechanism = 'personal_access_token'::text)
            AND (authentication_personal_access_token_id IS NOT NULL))
        OR ((action = ANY (ARRAY['bank_connection.history_updated'::text, 'bank_connection.balances_updated'::text]))
            AND (target_type = 'bank_connection'::text)
            AND (source = 'api'::text)
            AND (authentication_mechanism = 'scheduled'::text)
            AND (authentication_personal_access_token_id IS NULL))
        OR ((action = 'debt.deleted'::text)
            AND (source = 'api'::text)
            AND (authentication_mechanism = 'personal_access_token'::text)
            AND (authentication_personal_access_token_id IS NOT NULL))))
        OR ((authentication_ai_connection_id IS NOT NULL)
            AND (authentication_personal_access_token_id IS NULL)
            AND (authentication_mechanism = 'oauth_connection'::text)
            AND (source = 'api'::text)
            AND (action = 'journal_entry.created'::text))
        OR ((authentication_ai_connection_id IS NOT NULL)
            AND (authentication_personal_access_token_id IS NULL)
            AND (authentication_mechanism = 'oauth_connection'::text)
            AND (source = 'api'::text)
            AND (action = ANY (ARRAY['person.updated'::text,
                'transaction_field.updated'::text,
                'service_provider.updated'::text,
                'service.updated'::text,
                'wallet.updated'::text,
                'wallet_reference.updated'::text,
                'account.created'::text,
                'account.archived'::text,
                'account.unarchived'::text,
                'account.organization_updated'::text,
                'account.wallet_updated'::text,
                'asset.presentation_updated'::text,
                'asset.rate_updated'::text,
                'asset.historical_policy_updated'::text,
                'price_observation.created'::text,
                'category.created'::text,
                'category.updated'::text,
                'tag.created'::text,
                'tag.updated'::text,
                'journal_entry.created'::text,
                'journal_entry.edited'::text,
                'journal_entry.deleted'::text,
                'journal_entry.restored'::text,
                'space.reporting_currency_updated'::text,
                'budget.updated'::text,
                'debt.updated'::text,
                'debt.deleted'::text,
                'schedule.updated'::text,
                'bank_connection.configured'::text,
                'bank_connection.history_updated'::text,
                'bank_connection.balances_updated'::text])))
        OR ((action = 'account.deleted'::text)
            AND (source = 'api'::text)
            AND (authentication_mechanism = 'personal_access_token'::text)
            AND (authentication_personal_access_token_id IS NOT NULL))
        OR ((action = ANY (ARRAY['property_object.created'::text, 'property_object.valued'::text]))
            AND (source = 'api'::text)
            AND (((authentication_mechanism = 'personal_access_token'::text)
            AND (authentication_personal_access_token_id IS NOT NULL)
            AND (authentication_ai_connection_id IS NULL))
        OR ((authentication_mechanism = 'oauth_connection'::text) AND (authentication_ai_connection_id IS NOT NULL) AND (authentication_personal_access_token_id IS NULL))))
        OR ((action = 'property_object.owners_updated'::text)
            AND (source = 'api'::text)
            AND (((authentication_mechanism = 'personal_access_token'::text)
            AND (authentication_personal_access_token_id IS NOT NULL)
            AND (authentication_ai_connection_id IS NULL))
        OR ((authentication_mechanism = 'oauth_connection'::text) AND (authentication_ai_connection_id IS NOT NULL) AND (authentication_personal_access_token_id IS NULL))))
        OR ((action = ANY (ARRAY['crypto_connection.configured'::text,
                'crypto_connection.reviewed'::text]))
            AND (target_type = 'crypto_connection'::text)
            AND (source = 'api'::text)
            AND (authentication_mechanism = 'oauth_connection'::text)
            AND (authentication_ai_connection_id IS NOT NULL)
            AND (authentication_personal_access_token_id IS NULL)))),
    CONSTRAINT audit_events_safe_metadata_check CHECK ((safe_metadata = '{"version": 1}'::jsonb)),
    CONSTRAINT audit_events_source_check CHECK ((source = ANY (ARRAY['api'::text, 'local_console'::text])))
);

ALTER TABLE ONLY public.audit_events FORCE ROW LEVEL SECURITY;

CREATE TABLE public.bank_account_links (
    id uuid NOT NULL,
    financial_space_id uuid NOT NULL,
    owner_user_id uuid NOT NULL,
    connection_id uuid NOT NULL,
    source_id text NOT NULL,
    account_id uuid,
    name text NOT NULL,
    available boolean NOT NULL,
    currency text NOT NULL,
    identification_hash text NOT NULL,
    sync_interval_hours integer DEFAULT 24,
    settings_version integer DEFAULT 1 NOT NULL,
    next_sync_at timestamp with time zone DEFAULT now(),
    last_synced_at timestamp with time zone,
    sync_failed boolean DEFAULT false NOT NULL,
    sync_run_id uuid,
    sync_history_from date,
    CONSTRAINT bank_account_links_currency_check CHECK ((currency ~ '^[A-Z]{3}$'::text)),
    CONSTRAINT bank_account_links_identification_hash_check CHECK (((char_length(identification_hash) >= 1) AND (char_length(identification_hash) <= 2048))),
    CONSTRAINT bank_account_links_settings_version_check CHECK ((settings_version > 0)),
    CONSTRAINT bank_account_links_source_id_check CHECK (((char_length(source_id) >= 1) AND (char_length(source_id) <= 256))),
    CONSTRAINT bank_account_links_sync_interval_hours_check CHECK ((sync_interval_hours = ANY (ARRAY[6, 12, 24, 168])))
);

ALTER TABLE ONLY public.bank_account_links FORCE ROW LEVEL SECURITY;

CREATE TABLE public.bank_authorizations (
    id uuid NOT NULL,
    financial_space_id uuid NOT NULL,
    owner_user_id uuid NOT NULL,
    credential_id uuid NOT NULL,
    institution_name text NOT NULL,
    institution_country text NOT NULL,
    session_digest text NOT NULL,
    state_digest text NOT NULL,
    redirect_url text NOT NULL,
    url_envelope text NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    connection_id uuid,
    CONSTRAINT bank_authorizations_institution_country_check CHECK ((institution_country ~ '^[A-Z]{2}$'::text)),
    CONSTRAINT bank_authorizations_session_digest_check CHECK ((session_digest ~ '^[0-9a-f]{64}$'::text)),
    CONSTRAINT bank_authorizations_state_digest_check CHECK ((state_digest ~ '^[0-9a-f]{64}$'::text))
);

ALTER TABLE ONLY public.bank_authorizations FORCE ROW LEVEL SECURITY;

CREATE TABLE public.bank_balances (
    id uuid NOT NULL,
    financial_space_id uuid NOT NULL,
    owner_user_id uuid NOT NULL,
    account_link_id uuid NOT NULL,
    amount_atoms numeric(78,0) NOT NULL,
    decimal_places smallint NOT NULL,
    currency text NOT NULL,
    balance_type text NOT NULL,
    observed_at timestamp with time zone NOT NULL,
    source_time timestamp with time zone,
    reference_date date,
    CONSTRAINT bank_balances_balance_type_check CHECK ((balance_type = ANY (ARRAY['CLAV'::text, 'CLBD'::text, 'FWAV'::text, 'INFO'::text, 'ITAV'::text, 'ITBD'::text, 'OPAV'::text, 'OPBD'::text, 'OTHR'::text, 'PRCD'::text, 'VALU'::text, 'XPCD'::text]))),
    CONSTRAINT bank_balances_currency_check CHECK ((currency ~ '^[A-Z]{3}$'::text)),
    CONSTRAINT bank_balances_decimal_places_check CHECK (((decimal_places >= 0) AND (decimal_places <= 30)))
);

ALTER TABLE ONLY public.bank_balances FORCE ROW LEVEL SECURITY;

CREATE TABLE public.bank_connections (
    id uuid NOT NULL,
    financial_space_id uuid NOT NULL,
    owner_user_id uuid NOT NULL,
    credential_id uuid NOT NULL,
    institution_name text NOT NULL,
    institution_country text NOT NULL,
    service_id uuid,
    status text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    session_envelope text NOT NULL,
    valid_until timestamp with time zone NOT NULL,
    balances_observed_at timestamp with time zone,
    CONSTRAINT bank_connections_institution_country_check CHECK ((institution_country ~ '^[A-Z]{2}$'::text)),
    CONSTRAINT bank_connections_institution_name_check CHECK (((char_length(institution_name) >= 1) AND (char_length(institution_name) <= 200))),
    CONSTRAINT bank_connections_status_check CHECK ((status = ANY (ARRAY['connected'::text, 'needs_reauthorization'::text, 'expired'::text, 'disconnected'::text, 'error'::text])))
);

ALTER TABLE ONLY public.bank_connections FORCE ROW LEVEL SECURITY;

CREATE TABLE public.bank_history_links (
    financial_space_id uuid NOT NULL,
    owner_user_id uuid NOT NULL,
    source_identity text NOT NULL,
    payload_digest text NOT NULL,
    row_id uuid NOT NULL,
    account_id uuid NOT NULL,
    disposition text NOT NULL,
    journal_entry_id uuid,
    revision_id uuid,
    CONSTRAINT bank_history_links_check CHECK ((((disposition = ANY (ARRAY['imported'::text, 'linked'::text])) AND (journal_entry_id IS NOT NULL) AND (revision_id IS NOT NULL)) OR ((disposition = 'skipped'::text) AND (journal_entry_id IS NULL) AND (revision_id IS NULL)))),
    CONSTRAINT bank_history_links_disposition_check CHECK ((disposition = ANY (ARRAY['imported'::text, 'linked'::text, 'skipped'::text]))),
    CONSTRAINT bank_history_links_payload_digest_check CHECK ((payload_digest ~ '^[0-9a-f]{64}$'::text)),
    CONSTRAINT bank_history_links_source_identity_check CHECK ((source_identity ~ '^[0-9a-f]{64}$'::text))
);

ALTER TABLE ONLY public.bank_history_links FORCE ROW LEVEL SECURITY;

CREATE TABLE public.bank_history_rows (
    id uuid NOT NULL,
    financial_space_id uuid NOT NULL,
    owner_user_id uuid NOT NULL,
    run_id uuid NOT NULL,
    ordinal integer NOT NULL,
    source_identity text NOT NULL,
    identity_base text NOT NULL,
    payload_digest text NOT NULL,
    fallback_identity boolean NOT NULL,
    payload jsonb NOT NULL,
    CONSTRAINT bank_history_rows_identity_base_check CHECK ((identity_base ~ '^[0-9a-f]{64}$'::text)),
    CONSTRAINT bank_history_rows_ordinal_check CHECK (((ordinal >= 1) AND (ordinal <= 50000))),
    CONSTRAINT bank_history_rows_payload_check CHECK ((jsonb_typeof(payload) = 'object'::text)),
    CONSTRAINT bank_history_rows_payload_digest_check CHECK ((payload_digest ~ '^[0-9a-f]{64}$'::text)),
    CONSTRAINT bank_history_rows_source_identity_check CHECK ((source_identity ~ '^[0-9a-f]{64}$'::text))
);

ALTER TABLE ONLY public.bank_history_rows FORCE ROW LEVEL SECURITY;

CREATE TABLE public.bank_history_runs (
    id uuid NOT NULL,
    financial_space_id uuid NOT NULL,
    owner_user_id uuid NOT NULL,
    account_link_id uuid NOT NULL,
    date_from date,
    page integer DEFAULT 0 NOT NULL,
    row_count integer DEFAULT 0 NOT NULL,
    state text NOT NULL,
    cursor_envelope text,
    cursor_hashes jsonb DEFAULT '[]'::jsonb NOT NULL,
    earliest_date date,
    latest_date date,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT bank_history_runs_cursor_hashes_check CHECK ((jsonb_typeof(cursor_hashes) = 'array'::text)),
    CONSTRAINT bank_history_runs_page_check CHECK (((page >= 0) AND (page <= 500))),
    CONSTRAINT bank_history_runs_row_count_check CHECK (((row_count >= 0) AND (row_count <= 50000))),
    CONSTRAINT bank_history_runs_state_check CHECK ((state = ANY (ARRAY['loading'::text, 'ready'::text, 'error'::text, 'limited'::text])))
);

ALTER TABLE ONLY public.bank_history_runs FORCE ROW LEVEL SECURITY;

CREATE TABLE public.bank_import_identity_keys (
    financial_space_id uuid NOT NULL,
    owner_user_id uuid NOT NULL,
    provider text NOT NULL,
    application_id text NOT NULL,
    identification_hash text NOT NULL,
    envelope text NOT NULL,
    CONSTRAINT bank_import_identity_keys_application_id_check CHECK (((length(application_id) >= 1) AND (length(application_id) <= 2048))),
    CONSTRAINT bank_import_identity_keys_envelope_check CHECK (((length(envelope) >= 1) AND (length(envelope) <= 4096))),
    CONSTRAINT bank_import_identity_keys_identification_hash_check CHECK (((length(identification_hash) >= 1) AND (length(identification_hash) <= 2048))),
    CONSTRAINT bank_import_identity_keys_provider_check CHECK (((length(provider) >= 1) AND (length(provider) <= 80)))
);

ALTER TABLE ONLY public.bank_import_identity_keys FORCE ROW LEVEL SECURITY;

CREATE TABLE public.bank_provider_credentials (
    id uuid NOT NULL,
    financial_space_id uuid NOT NULL,
    owner_user_id uuid NOT NULL,
    provider text NOT NULL,
    ownership text DEFAULT 'byo'::text NOT NULL,
    name text NOT NULL,
    application_id uuid,
    secret_envelope text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    revoked_at timestamp with time zone,
    CONSTRAINT bank_provider_credentials_check CHECK (((provider = 'enable_banking'::text) = (application_id IS NOT NULL))),
    CONSTRAINT bank_provider_credentials_name_check CHECK (((char_length(name) >= 1) AND (char_length(name) <= 80))),
    CONSTRAINT bank_provider_credentials_ownership_check CHECK ((ownership = 'byo'::text)),
    CONSTRAINT bank_provider_credentials_provider_check CHECK ((provider = ANY (ARRAY['enable_banking'::text, 'simplefin'::text]))),
    CONSTRAINT bank_provider_credentials_revocation_check CHECK (((revoked_at IS NULL) = (secret_envelope IS NOT NULL))),
    CONSTRAINT bank_provider_credentials_secret_envelope_check CHECK (((char_length(secret_envelope) >= 40) AND (char_length(secret_envelope) <= 40000)))
);

ALTER TABLE ONLY public.bank_provider_credentials FORCE ROW LEVEL SECURITY;

CREATE TABLE public.budget_allocations (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    financial_space_id uuid NOT NULL,
    category_id uuid NOT NULL,
    asset_id uuid NOT NULL,
    start_date date NOT NULL,
    end_date date NOT NULL,
    timezone text NOT NULL,
    limit_atoms numeric(78,0) NOT NULL,
    version integer DEFAULT 1 NOT NULL,
    archived boolean DEFAULT false NOT NULL,
    CONSTRAINT budget_allocations_check CHECK ((start_date < end_date)),
    CONSTRAINT budget_allocations_check1 CHECK (((start_date = (date_trunc('month'::text, (start_date)::timestamp with time zone))::date) AND (end_date = ((start_date + '1 mon'::interval))::date))),
    CONSTRAINT budget_allocations_limit_atoms_check CHECK ((limit_atoms >= (0)::numeric)),
    CONSTRAINT budget_allocations_version_check CHECK ((version > 0))
);

ALTER TABLE ONLY public.budget_allocations FORCE ROW LEVEL SECURITY;

CREATE TABLE public.budget_members (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    financial_space_id uuid NOT NULL,
    budget_id uuid NOT NULL,
    category_id uuid NOT NULL
);

ALTER TABLE ONLY public.budget_members FORCE ROW LEVEL SECURITY;

CREATE TABLE public.categories (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    financial_space_id uuid NOT NULL,
    name text NOT NULL,
    direction text NOT NULL,
    version integer DEFAULT 1 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    archived_at timestamp with time zone,
    parent_id uuid,
    icon text,
    color text,
    sort_order integer DEFAULT 0 NOT NULL,
    template_code text,
    CONSTRAINT categories_color_check CHECK ((color ~ '^#[0-9a-fA-F]{6}$'::text)),
    CONSTRAINT categories_direction_check CHECK ((direction = ANY (ARRAY['expense'::text, 'income'::text]))),
    CONSTRAINT categories_icon_check CHECK ((icon = ANY (ARRAY['food'::text, 'home'::text, 'transport'::text, 'shopping'::text, 'health'::text, 'leisure'::text, 'income'::text, 'other'::text, 'groceries'::text, 'cafe'::text, 'car'::text, 'clothing'::text, 'electronics'::text, 'tools'::text, 'communication'::text, 'subscriptions'::text, 'travel'::text, 'family'::text, 'pets'::text, 'education'::text, 'payments'::text, 'gift'::text, 'charity'::text, 'business'::text]))),
    CONSTRAINT categories_name_check CHECK (((length(name) >= 1) AND (length(name) <= 80))),
    CONSTRAINT categories_not_self_parent CHECK ((parent_id IS DISTINCT FROM id)),
    CONSTRAINT categories_sort_order_check CHECK (((sort_order >= '-1000000'::integer) AND (sort_order <= 1000000))),
    CONSTRAINT categories_template_code_check CHECK (((template_code IS NULL) OR (template_code ~ '^[a-z][a-z0-9_]*$'::text))),
    CONSTRAINT categories_version_check CHECK ((version > 0))
);

ALTER TABLE ONLY public.categories FORCE ROW LEVEL SECURITY;

CREATE TABLE public.category_backing_accounts (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    financial_space_id uuid NOT NULL,
    category_id uuid NOT NULL,
    category_direction text NOT NULL,
    asset_id uuid NOT NULL,
    account_id uuid NOT NULL,
    account_visibility text GENERATED ALWAYS AS ('system'::text) STORED,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT category_backing_accounts_direction_check CHECK ((category_direction = ANY (ARRAY['expense'::text, 'income'::text])))
);

ALTER TABLE ONLY public.category_backing_accounts FORCE ROW LEVEL SECURITY;

CREATE TABLE public.crypto_account_bindings (
    financial_space_id uuid NOT NULL,
    owner_user_id uuid NOT NULL,
    connection_id uuid NOT NULL,
    source_asset_id text NOT NULL,
    account_id uuid NOT NULL,
    CONSTRAINT crypto_account_bindings_source_asset_id_check CHECK (((length(source_asset_id) >= 1) AND (length(source_asset_id) <= 256)))
);

ALTER TABLE ONLY public.crypto_account_bindings FORCE ROW LEVEL SECURITY;

CREATE TABLE public.crypto_assets (
    financial_space_id uuid NOT NULL,
    owner_user_id uuid NOT NULL,
    connection_id uuid NOT NULL,
    asset_id text NOT NULL,
    observation jsonb NOT NULL
);

ALTER TABLE ONLY public.crypto_assets FORCE ROW LEVEL SECURITY;

CREATE TABLE public.crypto_connections (
    financial_space_id uuid NOT NULL,
    id uuid NOT NULL,
    owner_user_id uuid NOT NULL,
    provider text NOT NULL,
    name text NOT NULL,
    kind text NOT NULL,
    chain text NOT NULL,
    address text,
    exchange text,
    account_identity text NOT NULL,
    snapshot jsonb,
    synced_at timestamp with time zone,
    next_sync_at timestamp with time zone,
    sync_state jsonb DEFAULT '{}'::jsonb NOT NULL,
    lease_id uuid,
    lease_until timestamp with time zone,
    last_error text,
    secret_envelope text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    revoked_at timestamp with time zone,
    sync_interval_hours integer DEFAULT 24,
    review_version integer DEFAULT 1 NOT NULL,
    CONSTRAINT crypto_connections_active_identity CHECK (((revoked_at IS NOT NULL) OR ((kind = 'blockchain'::text) AND (provider = 'debank'::text) AND (address IS NOT NULL) AND (address ~ '^0x[0-9a-f]{40}$'::text) AND (exchange IS NULL)) OR ((kind = 'exchange'::text) AND (provider = 'ccxt'::text) AND (address IS NULL) AND (exchange IS NOT NULL)))),
    CONSTRAINT crypto_connections_check1 CHECK (((revoked_at IS NULL) = (secret_envelope IS NOT NULL))),
    CONSTRAINT crypto_connections_deleted_state CHECK (((revoked_at IS NULL) OR ((name = 'Deleted connection'::text) AND (chain = ''::text) AND (address IS NULL) AND (exchange IS NULL) AND (account_identity = ''::text) AND (secret_envelope IS NULL) AND (snapshot IS NULL) AND (synced_at IS NULL) AND (next_sync_at IS NULL) AND (sync_state = '{}'::jsonb) AND (lease_id IS NULL) AND (lease_until IS NULL) AND (last_error IS NULL)))),
    CONSTRAINT crypto_connections_kind_check CHECK ((kind = ANY (ARRAY['blockchain'::text, 'exchange'::text]))),
    CONSTRAINT crypto_connections_name_check CHECK (((length(name) >= 1) AND (length(name) <= 80))),
    CONSTRAINT crypto_connections_provider_check CHECK ((provider = ANY (ARRAY['debank'::text, 'ccxt'::text]))),
    CONSTRAINT crypto_connections_review_version_check CHECK ((review_version > 0)),
    CONSTRAINT crypto_connections_secret_envelope_check CHECK (((length(secret_envelope) >= 40) AND (length(secret_envelope) <= 40000))),
    CONSTRAINT crypto_connections_sync_interval_hours_check CHECK ((sync_interval_hours = ANY (ARRAY[6, 12, 24, 168])))
);

ALTER TABLE ONLY public.crypto_connections FORCE ROW LEVEL SECURITY;

CREATE TABLE public.crypto_history (
    financial_space_id uuid NOT NULL,
    owner_user_id uuid NOT NULL,
    connection_id uuid NOT NULL,
    transaction_id text NOT NULL,
    revision integer NOT NULL,
    observation jsonb NOT NULL,
    changed boolean NOT NULL,
    observed_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT crypto_history_revision_check CHECK ((revision > 0))
);

ALTER TABLE ONLY public.crypto_history FORCE ROW LEVEL SECURITY;

CREATE TABLE public.crypto_prices (
    financial_space_id uuid NOT NULL,
    owner_user_id uuid NOT NULL,
    connection_id uuid NOT NULL,
    asset_id text NOT NULL,
    observed_at timestamp with time zone NOT NULL,
    provider text NOT NULL,
    observation jsonb NOT NULL
);

ALTER TABLE ONLY public.crypto_prices FORCE ROW LEVEL SECURITY;

CREATE TABLE public.crypto_review_decisions (
    financial_space_id uuid NOT NULL,
    owner_user_id uuid NOT NULL,
    source_identity text NOT NULL,
    connection_id uuid NOT NULL,
    transaction_id text NOT NULL,
    source_revision integer NOT NULL,
    payload_digest text NOT NULL,
    disposition text NOT NULL,
    command_id uuid NOT NULL,
    CONSTRAINT crypto_review_decisions_disposition_check CHECK ((disposition = ANY (ARRAY['imported'::text, 'linked'::text, 'skipped'::text]))),
    CONSTRAINT crypto_review_decisions_payload_digest_check CHECK ((payload_digest ~ '^[a-f0-9]{64}$'::text)),
    CONSTRAINT crypto_review_decisions_source_identity_check CHECK ((source_identity ~ '^[a-f0-9]{64}$'::text)),
    CONSTRAINT crypto_review_decisions_source_revision_check CHECK ((source_revision > 0))
);

ALTER TABLE ONLY public.crypto_review_decisions FORCE ROW LEVEL SECURITY;

CREATE TABLE public.crypto_review_entries (
    financial_space_id uuid NOT NULL,
    owner_user_id uuid NOT NULL,
    source_identity text NOT NULL,
    component_id text NOT NULL,
    journal_entry_id uuid NOT NULL,
    revision_id uuid NOT NULL
);

ALTER TABLE ONLY public.crypto_review_entries FORCE ROW LEVEL SECURITY;

CREATE TABLE public.crypto_sender_lookups (
    financial_space_id uuid NOT NULL,
    owner_user_id uuid NOT NULL,
    connection_id uuid NOT NULL,
    transaction_id text NOT NULL,
    revision integer NOT NULL,
    observation jsonb NOT NULL,
    expires_at timestamp with time zone NOT NULL
);

ALTER TABLE ONLY public.crypto_sender_lookups FORCE ROW LEVEL SECURITY;

CREATE TABLE public.crypto_source_aliases (
    financial_space_id uuid NOT NULL,
    owner_user_id uuid NOT NULL,
    key_identity text NOT NULL,
    account_identity text NOT NULL,
    CONSTRAINT crypto_source_aliases_account_identity_check CHECK ((account_identity ~ '^[a-f0-9]{64}$'::text)),
    CONSTRAINT crypto_source_aliases_key_identity_check CHECK ((key_identity ~ '^[a-f0-9]{64}$'::text))
);

ALTER TABLE ONLY public.crypto_source_aliases FORCE ROW LEVEL SECURITY;

CREATE TABLE public.csv_import_identity_keys (
    financial_space_id uuid NOT NULL,
    adapter_version text NOT NULL,
    envelope text NOT NULL,
    CONSTRAINT csv_import_identity_keys_adapter_version_check CHECK (((length(adapter_version) >= 1) AND (length(adapter_version) <= 80))),
    CONSTRAINT csv_import_identity_keys_envelope_check CHECK (((length(envelope) >= 1) AND (length(envelope) <= 4096)))
);

ALTER TABLE ONLY public.csv_import_identity_keys FORCE ROW LEVEL SECURITY;

CREATE TABLE public.debts (
    id uuid NOT NULL,
    financial_space_id uuid NOT NULL,
    account_id uuid NOT NULL,
    direction text NOT NULL,
    counterparty text NOT NULL,
    due_date date,
    note text NOT NULL,
    version integer DEFAULT 1 NOT NULL,
    deleted_at timestamp with time zone,
    CONSTRAINT debts_counterparty_check CHECK (((length(btrim(counterparty)) >= 1) AND (length(btrim(counterparty)) <= 80))),
    CONSTRAINT debts_direction_check CHECK ((direction = ANY (ARRAY['lent'::text, 'borrowed'::text]))),
    CONSTRAINT debts_note_check CHECK ((length(note) <= 2000)),
    CONSTRAINT debts_version_check CHECK ((version > 0))
);

ALTER TABLE ONLY public.debts FORCE ROW LEVEL SECURITY;

CREATE TABLE public.financial_services (
    id uuid NOT NULL,
    financial_space_id uuid NOT NULL,
    name text NOT NULL,
    archived boolean DEFAULT false NOT NULL,
    version integer DEFAULT 1 NOT NULL,
    provider text NOT NULL,
    kind text NOT NULL,
    custom_provider_id uuid,
    CONSTRAINT financial_service_custom_provider_code CHECK (((custom_provider_id IS NULL) OR (provider = ('custom.'::text || (custom_provider_id)::text)))),
    CONSTRAINT financial_services_kind_check CHECK ((kind = ANY (ARRAY['bank'::text, 'exchange'::text, 'fintech'::text, 'other'::text]))),
    CONSTRAINT financial_services_name_check CHECK (((length(btrim(name)) >= 1) AND (length(btrim(name)) <= 80))),
    CONSTRAINT financial_services_provider_check CHECK ((provider ~ '^[a-z0-9][a-z0-9._-]{0,63}$'::text)),
    CONSTRAINT financial_services_version_check CHECK ((version > 0))
);

ALTER TABLE ONLY public.financial_services FORCE ROW LEVEL SECURITY;

CREATE TABLE public.financial_space_members (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    financial_space_id uuid NOT NULL,
    user_id uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    role text DEFAULT 'editor'::text NOT NULL,
    departed_at timestamp with time zone,
    access_id uuid DEFAULT gen_random_uuid() NOT NULL,
    CONSTRAINT financial_space_members_role_check CHECK ((role = ANY (ARRAY['owner'::text, 'editor'::text])))
);

ALTER TABLE ONLY public.financial_space_members FORCE ROW LEVEL SECURITY;

CREATE TABLE public.financial_spaces (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    name text NOT NULL,
    base_asset_id uuid NOT NULL,
    base_asset_kind text DEFAULT 'fiat'::text NOT NULL,
    timezone text NOT NULL,
    default_locale text NOT NULL,
    archived_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    version integer DEFAULT 1 NOT NULL,
    CONSTRAINT financial_spaces_base_asset_kind_check CHECK ((base_asset_kind = ANY (ARRAY['fiat'::text, 'crypto'::text]))),
    CONSTRAINT financial_spaces_version_check CHECK ((version > 0))
);

ALTER TABLE ONLY public.financial_spaces FORCE ROW LEVEL SECURITY;

CREATE TABLE public.household_people (
    id uuid NOT NULL,
    financial_space_id uuid NOT NULL,
    name text NOT NULL,
    archived boolean DEFAULT false NOT NULL,
    version integer NOT NULL,
    CONSTRAINT household_people_name_check CHECK (((length(btrim(name)) >= 1) AND (length(btrim(name)) <= 80))),
    CONSTRAINT household_people_version_check CHECK ((version > 0))
);

ALTER TABLE ONLY public.household_people FORCE ROW LEVEL SECURITY;

CREATE TABLE public.identity_audit_events (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    action text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT identity_audit_events_action_check CHECK ((action = ANY (ARRAY['account.created'::text, 'session.created'::text, 'session.reauthenticated'::text, 'account.deleted'::text, 'account.erasure_completed'::text, 'space.ownership_transferred'::text])))
);

CREATE TABLE public.identity_logout_events (
    issuer text NOT NULL,
    event_hash text NOT NULL,
    subject text,
    provider_session_id text,
    issued_at timestamp with time zone NOT NULL,
    received_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT identity_logout_events_check CHECK (((subject IS NOT NULL) OR (provider_session_id IS NOT NULL)))
);

CREATE TABLE public.import_candidates (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    financial_space_id uuid NOT NULL,
    draft_id uuid NOT NULL,
    ordinal integer NOT NULL,
    candidate jsonb NOT NULL,
    CONSTRAINT import_candidates_ordinal_check CHECK (((ordinal >= 0) AND (ordinal <= 99999)))
);

ALTER TABLE ONLY public.import_candidates FORCE ROW LEVEL SECURITY;

CREATE TABLE public.import_draft_commands (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    financial_space_id uuid NOT NULL,
    draft_id uuid NOT NULL,
    actor_id uuid NOT NULL,
    key_hash text NOT NULL,
    request_digest text NOT NULL,
    result jsonb NOT NULL,
    CONSTRAINT import_draft_commands_key_hash_check CHECK ((key_hash ~ '^[0-9a-f]{64}$'::text)),
    CONSTRAINT import_draft_commands_request_digest_check CHECK ((request_digest ~ '^[0-9a-f]{64}$'::text))
);

ALTER TABLE ONLY public.import_draft_commands FORCE ROW LEVEL SECURITY;

CREATE TABLE public.import_drafts (
    id uuid NOT NULL,
    financial_space_id uuid NOT NULL,
    version integer DEFAULT 1 NOT NULL,
    status text DEFAULT 'uploading'::text NOT NULL,
    files jsonb NOT NULL,
    candidate_count integer NOT NULL,
    received_count integer DEFAULT 0 NOT NULL,
    retained_bytes integer DEFAULT 0 NOT NULL,
    proposal_count integer DEFAULT 0 NOT NULL,
    resolved_count integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    expires_at timestamp with time zone DEFAULT (now() + '7 days'::interval) NOT NULL,
    created_via text DEFAULT 'unknown'::text NOT NULL,
    session_id uuid,
    CONSTRAINT import_drafts_candidate_count_check CHECK (((candidate_count >= 1) AND (candidate_count <= 100000))),
    CONSTRAINT import_drafts_check CHECK (((received_count >= 0) AND (received_count <= candidate_count))),
    CONSTRAINT import_drafts_check1 CHECK (((resolved_count >= 0) AND (resolved_count <= proposal_count))),
    CONSTRAINT import_drafts_created_via_check CHECK ((created_via = ANY (ARRAY['web'::text, 'mcp'::text, 'api'::text, 'unknown'::text]))),
    CONSTRAINT import_drafts_proposal_count_check CHECK (((proposal_count >= 0) AND (proposal_count <= 20000))),
    CONSTRAINT import_drafts_retained_bytes_check CHECK (((retained_bytes >= 0) AND (retained_bytes <= 67108864))),
    CONSTRAINT import_drafts_status_check CHECK ((status = ANY (ARRAY['uploading'::text, 'resolving'::text, 'ready'::text, 'failed'::text, 'cancelled'::text]))),
    CONSTRAINT import_drafts_version_check CHECK (((version >= 1) AND (version <= 50001)))
);

ALTER TABLE ONLY public.import_drafts FORCE ROW LEVEL SECURITY;

CREATE TABLE public.import_proposals (
    id uuid NOT NULL,
    financial_space_id uuid NOT NULL,
    draft_id uuid NOT NULL,
    ordinal integer NOT NULL,
    source jsonb NOT NULL,
    decision jsonb,
    CONSTRAINT import_proposals_ordinal_check CHECK (((ordinal >= 0) AND (ordinal <= 19999)))
);

ALTER TABLE ONLY public.import_proposals FORCE ROW LEVEL SECURITY;

CREATE TABLE public.import_resource_mappings (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    financial_space_id uuid NOT NULL,
    source_identity text NOT NULL,
    assumption_digest text NOT NULL,
    resource_kind text NOT NULL,
    resource_id uuid NOT NULL,
    asset_id uuid GENERATED ALWAYS AS (
CASE
    WHEN (resource_kind = 'asset'::text) THEN resource_id
    ELSE NULL::uuid
END) STORED,
    account_id uuid GENERATED ALWAYS AS (
CASE
    WHEN (resource_kind = 'account'::text) THEN resource_id
    ELSE NULL::uuid
END) STORED,
    category_id uuid GENERATED ALWAYS AS (
CASE
    WHEN (resource_kind = 'category'::text) THEN resource_id
    ELSE NULL::uuid
END) STORED,
    tag_id uuid GENERATED ALWAYS AS (
CASE
    WHEN (resource_kind = 'tag'::text) THEN resource_id
    ELSE NULL::uuid
END) STORED,
    CONSTRAINT import_resource_mappings_assumption_digest_check CHECK ((assumption_digest ~ '^[0-9a-f]{64}$'::text)),
    CONSTRAINT import_resource_mappings_resource_kind_check CHECK ((resource_kind = ANY (ARRAY['asset'::text, 'account'::text, 'category'::text, 'tag'::text]))),
    CONSTRAINT import_resource_mappings_source_identity_check CHECK ((source_identity ~ '^[0-9a-f]{64}$'::text))
);

ALTER TABLE ONLY public.import_resource_mappings FORCE ROW LEVEL SECURITY;

CREATE TABLE public.import_results (
    id uuid NOT NULL,
    financial_space_id uuid NOT NULL,
    adapter_version text NOT NULL,
    source_set_identity text NOT NULL,
    plan_digest text NOT NULL,
    file_manifest jsonb NOT NULL,
    entry_count integer NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT import_results_adapter_version_check CHECK (((adapter_version = ANY (ARRAY['easyfinance-csv.v1'::text, 'enable-banking.v1'::text])) OR (adapter_version ~ '^migration\.[a-z][a-z0-9-]{0,47}\.v1$'::text) OR (adapter_version = 'crypto.v1'::text))),
    CONSTRAINT import_results_entry_count_check CHECK (((entry_count >= 1) AND (entry_count <= 100000))),
    CONSTRAINT import_results_file_manifest_check CHECK ((jsonb_typeof(file_manifest) = 'array'::text)),
    CONSTRAINT import_results_plan_digest_check CHECK ((plan_digest ~ '^[0-9a-f]{64}$'::text)),
    CONSTRAINT import_results_source_set_identity_check CHECK ((source_set_identity ~ '^[0-9a-f]{64}$'::text))
);

ALTER TABLE ONLY public.import_results FORCE ROW LEVEL SECURITY;

CREATE TABLE public.import_sessions (
    id uuid NOT NULL,
    financial_space_id uuid NOT NULL,
    actor_id uuid NOT NULL,
    key_hash text NOT NULL,
    request_digest text NOT NULL,
    plan jsonb NOT NULL,
    expires_at timestamp with time zone DEFAULT (now() + '7 days'::interval) NOT NULL,
    CONSTRAINT import_sessions_key_hash_check CHECK ((key_hash ~ '^[0-9a-f]{64}$'::text)),
    CONSTRAINT import_sessions_plan_check CHECK ((jsonb_typeof(plan) = 'object'::text)),
    CONSTRAINT import_sessions_request_digest_check CHECK ((request_digest ~ '^[0-9a-f]{64}$'::text))
);

ALTER TABLE ONLY public.import_sessions FORCE ROW LEVEL SECURITY;

CREATE TABLE public.import_source_links (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    financial_space_id uuid NOT NULL,
    import_result_id uuid NOT NULL,
    source_identity text NOT NULL,
    file_identity text,
    source_ordinal integer,
    journal_entry_id uuid NOT NULL,
    revision_id uuid NOT NULL,
    CONSTRAINT import_source_links_check CHECK ((((file_identity IS NULL) AND (source_ordinal IS NULL)) OR ((file_identity IS NOT NULL) AND (source_ordinal IS NOT NULL) AND (source_ordinal > 0)))),
    CONSTRAINT import_source_links_file_identity_check CHECK ((file_identity ~ '^[0-9a-f]{64}$'::text)),
    CONSTRAINT import_source_links_source_identity_check CHECK ((source_identity ~ '^[0-9a-f]{64}$'::text))
);

ALTER TABLE ONLY public.import_source_links FORCE ROW LEVEL SECURITY;

CREATE TABLE public.journal_entries (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    financial_space_id uuid NOT NULL,
    origin text NOT NULL,
    entry_kind text NOT NULL,
    opening_account_id uuid,
    current_revision_id uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    opening_account_visibility text GENERATED ALWAYS AS (
CASE
    WHEN (entry_kind = 'opening'::text) THEN 'user'::text
    ELSE NULL::text
END) STORED,
    CONSTRAINT journal_entries_entry_kind_check CHECK ((entry_kind = ANY (ARRAY['opening'::text, 'expense'::text, 'income'::text, 'transfer'::text]))),
    CONSTRAINT journal_entries_opening_shape CHECK ((((entry_kind = 'opening'::text) AND (opening_account_id IS NOT NULL)) OR ((entry_kind <> 'opening'::text) AND (opening_account_id IS NULL)))),
    CONSTRAINT journal_entries_origin_check CHECK ((origin = ANY (ARRAY['manual'::text, 'api'::text, 'import'::text])))
);

ALTER TABLE ONLY public.journal_entries FORCE ROW LEVEL SECURITY;

CREATE TABLE public.journal_entry_revisions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    financial_space_id uuid NOT NULL,
    journal_entry_id uuid NOT NULL,
    revision_number integer NOT NULL,
    operation text NOT NULL,
    state text NOT NULL,
    effective_date date NOT NULL,
    timezone text NOT NULL,
    actor_id uuid NOT NULL,
    correlation_id uuid NOT NULL,
    committed_at timestamp with time zone NOT NULL,
    ledger_version bigint NOT NULL,
    execution_source_asset_id uuid,
    execution_source_quantity numeric(78,0),
    execution_destination_asset_id uuid,
    execution_destination_quantity numeric(78,0),
    execution_rate_numerator numeric(108,0),
    execution_rate_denominator numeric(108,0),
    comment text,
    previous_revision_id uuid,
    entry_kind text NOT NULL,
    opening_account_id uuid,
    transaction_category_id uuid,
    transfer_source_account_id uuid,
    transfer_destination_account_id uuid,
    category_direction text GENERATED ALWAYS AS (
CASE
    WHEN (entry_kind = ANY (ARRAY['expense'::text, 'income'::text])) THEN entry_kind
    ELSE NULL::text
END) STORED,
    user_account_visibility text GENERATED ALWAYS AS ('user'::text) STORED,
    participant_id uuid,
    fee_quantity numeric(78,0),
    fee_asset_id uuid,
    fee_category_id uuid,
    fee_included_in_source boolean,
    fee_category_direction text GENERATED ALWAYS AS (
CASE
    WHEN (fee_category_id IS NOT NULL) THEN 'expense'::text
    ELSE NULL::text
END) STORED,
    merchant text,
    CONSTRAINT journal_entry_revisions_comment_check CHECK (((comment IS NULL) OR (octet_length(comment) <= 49152))),
    CONSTRAINT journal_entry_revisions_execution_shape_check CHECK (
        (((execution_source_asset_id IS NULL)
            AND (execution_source_quantity IS NULL)
            AND (execution_destination_asset_id IS NULL)
            AND (execution_destination_quantity IS NULL)
            AND (execution_rate_numerator IS NULL)
            AND (execution_rate_denominator IS NULL))
        OR ((execution_source_asset_id IS NOT NULL)
            AND (execution_source_quantity IS NOT NULL)
            AND (execution_source_quantity > (0)::numeric)
            AND (execution_destination_asset_id IS NOT NULL)
            AND (execution_destination_quantity IS NOT NULL)
            AND (execution_destination_quantity > (0)::numeric)
            AND (execution_source_asset_id <> execution_destination_asset_id)
            AND (execution_rate_numerator IS NOT NULL)
            AND (execution_rate_numerator > (0)::numeric)
            AND (execution_rate_denominator IS NOT NULL)
            AND (execution_rate_denominator > (0)::numeric)))),
    CONSTRAINT journal_entry_revisions_ledger_version_check CHECK ((ledger_version > 0)),
    CONSTRAINT journal_entry_revisions_merchant_check CHECK (((merchant IS NULL) OR (char_length(merchant) <= 2000))),
    CONSTRAINT journal_entry_revisions_timezone_check CHECK (((length(timezone) >= 1) AND (length(timezone) <= 64))),
    CONSTRAINT journal_revision_chain_shape CHECK ((((revision_number = 1) AND (previous_revision_id IS NULL) AND (operation = 'create'::text) AND (state = 'posted'::text)) OR ((revision_number > 1) AND (previous_revision_id IS NOT NULL) AND (((operation = ANY (ARRAY['edit'::text, 'restore'::text])) AND (state = 'posted'::text)) OR ((operation = 'delete'::text) AND (state = 'deleted'::text)))))),
    CONSTRAINT journal_revision_kind CHECK ((entry_kind = ANY (ARRAY['opening'::text, 'expense'::text, 'income'::text, 'transfer'::text]))),
    CONSTRAINT journal_revision_participant_kind_check CHECK (((participant_id IS NULL) OR ((state = 'posted'::text) AND (entry_kind = ANY (ARRAY['expense'::text, 'income'::text, 'transfer'::text]))))),
    CONSTRAINT journal_revision_snapshot_shape CHECK (
        (((entry_kind = 'opening'::text)
            AND (opening_account_id IS NOT NULL)
            AND (transaction_category_id IS NULL)
            AND (transfer_source_account_id IS NULL)
            AND (transfer_destination_account_id IS NULL))
        OR ((entry_kind = ANY (ARRAY['expense'::text, 'income'::text]))
            AND (opening_account_id IS NULL)
            AND (transaction_category_id IS NOT NULL)
            AND (transfer_source_account_id IS NULL)
            AND (transfer_destination_account_id IS NULL))
        OR ((entry_kind = 'transfer'::text)
            AND (opening_account_id IS NULL)
            AND (transaction_category_id IS NULL)
            AND (transfer_source_account_id IS NOT NULL)
            AND (transfer_destination_account_id IS NOT NULL)
            AND (transfer_source_account_id <> transfer_destination_account_id)))),
    CONSTRAINT revision_fee_complete CHECK (
        (((fee_quantity IS NULL) AND (fee_asset_id IS NULL) AND (fee_category_id IS NULL) AND (fee_included_in_source IS NULL))
        OR ((fee_quantity IS NOT NULL)
            AND (fee_quantity > (0)::numeric)
            AND (fee_asset_id IS NOT NULL)
            AND (fee_category_id IS NOT NULL)
            AND (fee_included_in_source IS NOT NULL)
            AND (entry_kind = 'transfer'::text)
            AND ((execution_source_asset_id IS NULL)
        OR ((fee_asset_id = execution_source_asset_id) AND (execution_source_asset_id <> execution_destination_asset_id))))))
);

ALTER TABLE ONLY public.journal_entry_revisions FORCE ROW LEVEL SECURITY;

CREATE TABLE public.journal_revision_fields (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    financial_space_id uuid NOT NULL,
    revision_id uuid NOT NULL,
    field_id uuid NOT NULL,
    option_id uuid NOT NULL
);

ALTER TABLE ONLY public.journal_revision_fields FORCE ROW LEVEL SECURITY;

CREATE TABLE public.journal_revision_items (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    financial_space_id uuid NOT NULL,
    revision_id uuid NOT NULL,
    item_index integer NOT NULL,
    asset_id uuid NOT NULL,
    name text NOT NULL,
    amount_atoms numeric(78,0) NOT NULL,
    category_id uuid,
    quantity text,
    unit text,
    unit_price_atoms numeric(78,0),
    discount_atoms numeric(78,0),
    CONSTRAINT journal_revision_items_amount_atoms_check CHECK ((amount_atoms >= (0)::numeric)),
    CONSTRAINT journal_revision_items_discount_atoms_check CHECK ((discount_atoms >= (0)::numeric)),
    CONSTRAINT journal_revision_items_item_index_check CHECK (((item_index >= 0) AND (item_index <= 199))),
    CONSTRAINT journal_revision_items_name_check CHECK (((length(btrim(name)) >= 1) AND (length(btrim(name)) <= 240))),
    CONSTRAINT journal_revision_items_quantity_check CHECK (((quantity IS NULL) OR ((length(quantity) <= 40) AND (quantity ~ '^(0|[1-9][0-9]*)(\.[0-9]{0,5}[1-9])?$'::text) AND ((quantity)::numeric > (0)::numeric)))),
    CONSTRAINT journal_revision_items_unit_check CHECK (((unit IS NULL) OR ((length(btrim(unit)) >= 1) AND (length(btrim(unit)) <= 24)))),
    CONSTRAINT journal_revision_items_unit_price_atoms_check CHECK ((unit_price_atoms >= (0)::numeric))
);

ALTER TABLE ONLY public.journal_revision_items FORCE ROW LEVEL SECURITY;

CREATE TABLE public.journal_revision_tags (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    financial_space_id uuid NOT NULL,
    revision_id uuid NOT NULL,
    tag_id uuid NOT NULL
);

ALTER TABLE ONLY public.journal_revision_tags FORCE ROW LEVEL SECURITY;

CREATE TABLE public.ledger_account_day_totals (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    financial_space_id uuid NOT NULL,
    account_id uuid NOT NULL,
    asset_id uuid NOT NULL,
    effective_date date NOT NULL,
    quantity numeric NOT NULL,
    income numeric NOT NULL,
    expense numeric NOT NULL,
    row_count bigint NOT NULL,
    CONSTRAINT ledger_account_day_totals_expense_check CHECK ((expense = trunc(expense))),
    CONSTRAINT ledger_account_day_totals_income_check CHECK ((income = trunc(income))),
    CONSTRAINT ledger_account_day_totals_quantity_check CHECK ((quantity = trunc(quantity))),
    CONSTRAINT ledger_account_day_totals_row_count_check CHECK ((row_count >= 0))
);

ALTER TABLE ONLY public.ledger_account_day_totals FORCE ROW LEVEL SECURITY;

CREATE TABLE public.ledger_flow_day_totals (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    financial_space_id uuid NOT NULL,
    account_id uuid NOT NULL,
    asset_id uuid NOT NULL,
    effective_date date NOT NULL,
    category_id uuid,
    flow_kind text NOT NULL,
    quantity numeric NOT NULL,
    row_count bigint NOT NULL,
    CONSTRAINT ledger_flow_day_totals_flow_kind_check CHECK ((flow_kind = ANY (ARRAY['opening'::text, 'expense'::text, 'income'::text, 'transfer'::text, 'transfer_fee'::text]))),
    CONSTRAINT ledger_flow_day_totals_quantity_check CHECK ((quantity = trunc(quantity))),
    CONSTRAINT ledger_flow_day_totals_row_count_check CHECK ((row_count >= 0))
);

ALTER TABLE ONLY public.ledger_flow_day_totals FORCE ROW LEVEL SECURITY;

CREATE TABLE public.ledger_read_state (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    financial_space_id uuid NOT NULL,
    format_version integer NOT NULL,
    financial_version bigint NOT NULL,
    operation_count bigint NOT NULL,
    CONSTRAINT ledger_read_state_financial_version_check CHECK ((financial_version >= 0)),
    CONSTRAINT ledger_read_state_format_version_check CHECK ((format_version > 0)),
    CONSTRAINT ledger_read_state_operation_count_check CHECK ((operation_count >= 0))
);

ALTER TABLE ONLY public.ledger_read_state FORCE ROW LEVEL SECURITY;

CREATE TABLE public.ledger_versions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    financial_space_id uuid NOT NULL,
    version bigint NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    configuration_version bigint DEFAULT 0 NOT NULL,
    CONSTRAINT ledger_versions_configuration_version_check CHECK (((configuration_version >= 0) AND (configuration_version <= version))),
    CONSTRAINT ledger_versions_version_check CHECK ((version > 0))
);

ALTER TABLE ONLY public.ledger_versions FORCE ROW LEVEL SECURITY;

CREATE TABLE public.login_throttle (
    scope text NOT NULL,
    subject_hash text NOT NULL,
    failure_count integer NOT NULL,
    window_started_at timestamp with time zone NOT NULL,
    locked_until timestamp with time zone,
    CONSTRAINT login_throttle_failure_count_check CHECK ((failure_count >= 0)),
    CONSTRAINT login_throttle_scope_check CHECK ((scope = ANY (ARRAY['account'::text, 'address'::text])))
);

CREATE TABLE public.market_instruments (
    id text NOT NULL,
    kind text NOT NULL,
    code text NOT NULL,
    chain text,
    contract text,
    coin_id text,
    CONSTRAINT market_instruments_check CHECK ((((kind = 'fiat'::text) AND (chain IS NULL) AND (contract IS NULL) AND (coin_id IS NULL)) OR ((kind = 'crypto'::text) AND (chain IS NOT NULL)))),
    CONSTRAINT market_instruments_code_check CHECK (((length(code) >= 1) AND (length(code) <= 16))),
    CONSTRAINT market_instruments_id_check CHECK (((length(id) >= 1) AND (length(id) <= 192))),
    CONSTRAINT market_instruments_kind_check CHECK ((kind = ANY (ARRAY['fiat'::text, 'crypto'::text])))
);

CREATE TABLE public.market_observations (
    instrument_id text NOT NULL,
    series text NOT NULL,
    day date NOT NULL,
    rate_atoms numeric(78,0) NOT NULL,
    rate_scale integer NOT NULL,
    inverse boolean NOT NULL,
    market_cap text,
    volume_24h text,
    observed_at timestamp with time zone NOT NULL,
    fetched_at timestamp with time zone NOT NULL,
    source text NOT NULL,
    CONSTRAINT market_observations_check CHECK ((isfinite(fetched_at) AND (fetched_at >= observed_at))),
    CONSTRAINT market_observations_day_check CHECK (isfinite(day)),
    CONSTRAINT market_observations_market_cap_check CHECK ((market_cap ~ '^(0|[1-9][0-9]{0,47})(\.[0-9]{1,30})?$'::text)),
    CONSTRAINT market_observations_observed_at_check CHECK (isfinite(observed_at)),
    CONSTRAINT market_observations_rate_atoms_check CHECK ((rate_atoms > (0)::numeric)),
    CONSTRAINT market_observations_rate_scale_check CHECK (((rate_scale >= 0) AND (rate_scale <= 30))),
    CONSTRAINT market_observations_series_check CHECK ((series = ANY (ARRAY['current'::text, 'historical'::text]))),
    CONSTRAINT market_observations_source_check CHECK ((source = ANY (ARRAY['Google Finance'::text, 'Frankfurter'::text, 'CoinGecko'::text]))),
    CONSTRAINT market_observations_volume_24h_check CHECK ((volume_24h ~ '^(0|[1-9][0-9]{0,47})(\.[0-9]{1,30})?$'::text))
);

CREATE TABLE public.market_refresh_jobs (
    instrument_id text NOT NULL,
    series text NOT NULL,
    cursor_day date NOT NULL,
    next_attempt_at timestamp with time zone NOT NULL,
    lease_token uuid,
    lease_until timestamp with time zone,
    failed boolean DEFAULT false NOT NULL,
    CONSTRAINT market_refresh_jobs_check CHECK (((lease_token IS NULL) = (lease_until IS NULL))),
    CONSTRAINT market_refresh_jobs_cursor_day_check CHECK (isfinite(cursor_day)),
    CONSTRAINT market_refresh_jobs_series_check CHECK ((series = ANY (ARRAY['current'::text, 'historical'::text])))
);

CREATE TABLE public.mcp_api_previews (
    id uuid NOT NULL,
    financial_space_id uuid NOT NULL,
    connection_id uuid NOT NULL,
    operation_id text NOT NULL,
    request jsonb NOT NULL,
    receipt text NOT NULL,
    next_offset integer,
    last_offset integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    completed_at timestamp with time zone,
    credential_id uuid,
    CONSTRAINT mcp_api_previews_last_offset_check CHECK ((last_offset >= 0)),
    CONSTRAINT mcp_api_previews_next_offset_check CHECK ((next_offset > 0)),
    CONSTRAINT mcp_api_previews_operation_id_check CHECK ((operation_id = ANY (ARRAY['previewJournalCorrection'::text, 'previewJournalCorrectionBatch'::text, 'previewTransaction'::text, 'previewItemizedTransaction'::text, 'previewTransfer'::text, 'previewFeeTransfer'::text, 'previewAccountOpening'::text, 'previewImportPromotion'::text, 'previewRetailReceipt'::text]))),
    CONSTRAINT mcp_api_previews_receipt_check CHECK (((length(receipt) >= 1) AND (length(receipt) <= 16384))),
    CONSTRAINT mcp_api_previews_request_check CHECK ((jsonb_typeof(request) = 'object'::text))
);

ALTER TABLE ONLY public.mcp_api_previews FORCE ROW LEVEL SECURITY;

CREATE TABLE public.mcp_oauth_clients (
    id text NOT NULL,
    name text NOT NULL,
    redirect_uris text[] NOT NULL,
    grant_client_id text NOT NULL,
    created_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    approved_at timestamp with time zone,
    CONSTRAINT mcp_oauth_clients_grant_client_id_check CHECK ((grant_client_id = ANY (ARRAY['valtally-chatgpt'::text, 'valtally-claude'::text, 'valtally-cli'::text]))),
    CONSTRAINT mcp_oauth_clients_id_check CHECK (((length(id) >= 1) AND (length(id) <= 100))),
    CONSTRAINT mcp_oauth_clients_name_check CHECK (((length(name) >= 1) AND (length(name) <= 100))),
    CONSTRAINT mcp_oauth_clients_redirect_uris_check CHECK (((cardinality(redirect_uris) >= 1) AND (cardinality(redirect_uris) <= 8)))
);

CREATE TABLE public.mcp_oauth_codes (
    id uuid NOT NULL,
    financial_space_id uuid NOT NULL,
    code_hash text NOT NULL,
    connection_id uuid NOT NULL,
    client_id text NOT NULL,
    redirect_uri text NOT NULL,
    challenge text NOT NULL,
    scopes text[] NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    CONSTRAINT mcp_oauth_codes_challenge_check CHECK ((length(challenge) = 43)),
    CONSTRAINT mcp_oauth_codes_code_hash_check CHECK ((length(code_hash) = 64)),
    CONSTRAINT mcp_oauth_codes_redirect_uri_check CHECK ((length(redirect_uri) <= 2048)),
    CONSTRAINT mcp_oauth_codes_scopes_check CHECK ((scopes <@ ARRAY['valtally.read'::text, 'valtally.write'::text, 'offline_access'::text]))
);

ALTER TABLE ONLY public.mcp_oauth_codes FORCE ROW LEVEL SECURITY;

CREATE TABLE public.mcp_oauth_tokens (
    id uuid NOT NULL,
    financial_space_id uuid NOT NULL,
    connection_id uuid NOT NULL,
    client_id text NOT NULL,
    access_hash text NOT NULL,
    refresh_hash text NOT NULL,
    scopes text[] NOT NULL,
    issued_at timestamp with time zone NOT NULL,
    access_expires_at timestamp with time zone NOT NULL,
    refresh_expires_at timestamp with time zone NOT NULL,
    CONSTRAINT mcp_oauth_tokens_access_hash_check CHECK ((length(access_hash) = 64)),
    CONSTRAINT mcp_oauth_tokens_refresh_hash_check CHECK ((length(refresh_hash) = 64)),
    CONSTRAINT mcp_oauth_tokens_scopes_check CHECK ((scopes <@ ARRAY['valtally.read'::text, 'valtally.write'::text, 'offline_access'::text]))
);

ALTER TABLE ONLY public.mcp_oauth_tokens FORCE ROW LEVEL SECURITY;

CREATE TABLE public.mcp_transaction_previews (
    id uuid NOT NULL,
    financial_space_id uuid NOT NULL,
    connection_id uuid NOT NULL,
    command_id uuid NOT NULL,
    command jsonb NOT NULL,
    receipt text NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    created_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    completed_at timestamp with time zone,
    credential_id uuid,
    CONSTRAINT mcp_transaction_previews_command_check CHECK ((jsonb_typeof(command) = 'object'::text)),
    CONSTRAINT mcp_transaction_previews_receipt_check CHECK (((length(receipt) >= 1) AND (length(receipt) <= 16384)))
);

ALTER TABLE ONLY public.mcp_transaction_previews FORCE ROW LEVEL SECURITY;

CREATE TABLE public.mutation_results (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    financial_space_id uuid NOT NULL,
    actor_id uuid NOT NULL,
    operation_id text NOT NULL,
    idempotency_key_hash text NOT NULL,
    request_digest text NOT NULL,
    result_resource_type text NOT NULL,
    result_resource_id uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    account_result_id uuid GENERATED ALWAYS AS (
CASE
    WHEN (result_resource_type = 'account'::text) THEN result_resource_id
    ELSE NULL::uuid
END) STORED,
    journal_entry_result_id uuid GENERATED ALWAYS AS (
CASE
    WHEN (result_resource_type = 'journal_entry'::text) THEN result_resource_id
    ELSE NULL::uuid
END) STORED,
    category_result_id uuid GENERATED ALWAYS AS (
CASE
    WHEN (result_resource_type = 'category'::text) THEN result_resource_id
    ELSE NULL::uuid
END) STORED,
    import_result_id uuid GENERATED ALWAYS AS (
CASE
    WHEN (result_resource_type = 'import_result'::text) THEN result_resource_id
    ELSE NULL::uuid
END) STORED,
    asset_result_id uuid GENERATED ALWAYS AS (
CASE
    WHEN (result_resource_type = 'asset'::text) THEN result_resource_id
    ELSE NULL::uuid
END) STORED,
    tag_result_id uuid GENERATED ALWAYS AS (
CASE
    WHEN (result_resource_type = 'tag'::text) THEN result_resource_id
    ELSE NULL::uuid
END) STORED,
    service_result_id uuid GENERATED ALWAYS AS (
CASE
    WHEN (result_resource_type = 'service'::text) THEN result_resource_id
    ELSE NULL::uuid
END) STORED,
    wallet_result_id uuid GENERATED ALWAYS AS (
CASE
    WHEN (result_resource_type = 'wallet'::text) THEN result_resource_id
    ELSE NULL::uuid
END) STORED,
    wallet_reference_result_id uuid GENERATED ALWAYS AS (
CASE
    WHEN (result_resource_type = 'wallet_reference'::text) THEN result_resource_id
    ELSE NULL::uuid
END) STORED,
    service_provider_result_id uuid GENERATED ALWAYS AS (
CASE
    WHEN (result_resource_type = 'service_provider'::text) THEN result_resource_id
    ELSE NULL::uuid
END) STORED,
    person_result_id uuid GENERATED ALWAYS AS (
CASE
    WHEN (result_resource_type = 'person'::text) THEN result_resource_id
    ELSE NULL::uuid
END) STORED,
    transaction_field_result_id uuid GENERATED ALWAYS AS (
CASE
    WHEN (result_resource_type = 'transaction_field'::text) THEN result_resource_id
    ELSE NULL::uuid
END) STORED,
    bank_credential_result_id uuid GENERATED ALWAYS AS (
CASE
    WHEN (result_resource_type = 'bank_provider_credential'::text) THEN result_resource_id
    ELSE NULL::uuid
END) STORED,
    bank_authorization_ref_id uuid GENERATED ALWAYS AS (
CASE
    WHEN (result_resource_type = 'bank_authorization'::text) THEN result_resource_id
    ELSE NULL::uuid
END) STORED,
    bank_connection_ref_id uuid GENERATED ALWAYS AS (
CASE
    WHEN (result_resource_type = 'bank_connection'::text) THEN result_resource_id
    ELSE NULL::uuid
END) STORED,
    bank_history_ref_id uuid GENERATED ALWAYS AS (
CASE
    WHEN (result_resource_type = 'bank_history'::text) THEN result_resource_id
    ELSE NULL::uuid
END) STORED,
    budget_result_id uuid GENERATED ALWAYS AS (
CASE
    WHEN (result_resource_type = 'budget'::text) THEN result_resource_id
    ELSE NULL::uuid
END) STORED,
    debt_result_id uuid GENERATED ALWAYS AS (
CASE
    WHEN (result_resource_type = 'debt'::text) THEN result_resource_id
    ELSE NULL::uuid
END) STORED,
    schedule_result_id uuid GENERATED ALWAYS AS (
CASE
    WHEN (result_resource_type = 'schedule'::text) THEN result_resource_id
    ELSE NULL::uuid
END) STORED,
    observation_result_id uuid GENERATED ALWAYS AS (
CASE
    WHEN (result_resource_type = 'price_observation'::text) THEN result_resource_id
    ELSE NULL::uuid
END) STORED,
    crypto_connection_result_id uuid GENERATED ALWAYS AS (
CASE
    WHEN (result_resource_type = 'crypto_connection'::text) THEN result_resource_id
    ELSE NULL::uuid
END) STORED,
    property_object_result_id uuid GENERATED ALWAYS AS (
CASE
    WHEN (result_resource_type = 'property_object'::text) THEN result_resource_id
    ELSE NULL::uuid
END) STORED,
    CONSTRAINT mutation_results_idempotency_key_hash_check CHECK ((idempotency_key_hash ~ '^[0-9a-f]{64}$'::text)),
    CONSTRAINT mutation_results_request_digest_check CHECK ((request_digest ~ '^[0-9a-f]{64}$'::text)),
    CONSTRAINT mutation_results_variant_check CHECK (
        (((operation_id = 'setPerson'::text) AND (result_resource_type = 'person'::text))
        OR ((operation_id = 'setTransactionField'::text) AND (result_resource_type = 'transaction_field'::text))
        OR ((operation_id = 'updateSpaceSettings'::text) AND (result_resource_type = 'financial_space'::text) AND (result_resource_id = financial_space_id))
        OR ((operation_id = 'setCustomServiceProvider'::text) AND (result_resource_type = 'service_provider'::text))
        OR ((operation_id = ANY (ARRAY['createAccount'::text, 'createWalletAccount'::text, 'setAccountArchived'::text, 'setAccountOrganization'::text, 'setAccountWallet'::text, 'setAccountOwners'::text]))
            AND (result_resource_type = 'account'::text))
        OR ((operation_id = 'setAssetPresentation'::text) AND (result_resource_type = 'asset'::text))
        OR ((operation_id = ANY (ARRAY['createOpening'::text, 'createTransaction'::text, 'createTransfer'::text, 'correctJournalEntry'::text]))
            AND (result_resource_type = 'journal_entry'::text))
        OR ((operation_id = ANY (ARRAY['createCategory'::text, 'setCategory'::text])) AND (result_resource_type = 'category'::text))
        OR ((operation_id = 'setTag'::text) AND (result_resource_type = 'tag'::text))
        OR ((operation_id = 'setService'::text) AND (result_resource_type = 'service'::text))
        OR ((operation_id = ANY (ARRAY['setWallet'::text, 'setWalletOwners'::text])) AND (result_resource_type = 'wallet'::text))
        OR ((operation_id = 'setWalletReference'::text) AND (result_resource_type = 'wallet_reference'::text))
        OR ((operation_id = 'applyImport'::text) AND (result_resource_type = 'import_result'::text))
        OR ((operation_id = 'createBankProviderCredential'::text) AND (result_resource_type = 'bank_provider_credential'::text))
        OR (((operation_id = 'startBankAuthorization'::text) AND (result_resource_type = 'bank_authorization'::text))
        OR ((operation_id = ANY (ARRAY['completeBankAuthorization'::text, 'refreshBankBalances'::text])) AND (result_resource_type = 'bank_connection'::text)))
        OR ((operation_id = ANY (ARRAY['createBankHistory'::text, 'fetchBankHistoryPage'::text, 'applyBankHistory'::text])) AND (result_resource_type = 'bank_history'::text))
        OR ((operation_id = 'setAssetRate'::text) AND (result_resource_type = 'asset'::text))
        OR ((operation_id = 'setBudget'::text) AND (result_resource_type = 'budget'::text))
        OR ((operation_id = 'setDebt'::text) AND (result_resource_type = 'debt'::text))
        OR ((operation_id = ANY (ARRAY['setSchedule'::text, 'resolveSchedule'::text])) AND (result_resource_type = 'schedule'::text))
        OR (((operation_id = 'createPriceObservation'::text) AND (result_resource_type = 'price_observation'::text))
        OR ((operation_id = 'setHistoricalRatePolicy'::text) AND (result_resource_type = 'asset'::text)))
        OR ((operation_id = 'setBankAccountSettings'::text) AND (result_resource_type = 'bank_connection'::text))
        OR ((operation_id = 'deleteDebt'::text) AND (result_resource_type = 'debt'::text))
        OR ((operation_id = 'revokeBankProviderCredential'::text) AND (result_resource_type = 'bank_provider_credential'::text))
        OR ((operation_id = ANY (ARRAY['createCryptoConnection'::text, 'revokeCryptoConnection'::text])) AND (result_resource_type = 'crypto_connection'::text))
        OR ((operation_id = 'deleteUnusedAccount'::text) AND (result_resource_type = 'account'::text))
        OR ((operation_id = ANY (ARRAY['setCryptoReviewSettings'::text, 'applyCryptoReview'::text])) AND (result_resource_type = 'crypto_connection'::text))
        OR ((operation_id = ANY (ARRAY['createPropertyObject'::text, 'setPropertyValuation'::text])) AND (result_resource_type = 'property_object'::text))
        OR ((operation_id = 'setPropertyOwners'::text) AND (result_resource_type = 'property_object'::text))))
);

ALTER TABLE ONLY public.mutation_results FORCE ROW LEVEL SECURITY;

CREATE TABLE public.operation_quota_policy (
    id boolean DEFAULT true NOT NULL,
    activated_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    legacy_subscription_count bigint DEFAULT 0 NOT NULL,
    legacy_grant_count bigint DEFAULT 0 NOT NULL,
    CONSTRAINT operation_quota_policy_id_check CHECK (id)
);

CREATE TABLE public.operator_access_audit (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    operator_user_id uuid NOT NULL,
    target_user_id uuid,
    plugin_id text,
    action text NOT NULL,
    version integer,
    enabled boolean,
    requires_pro boolean,
    restricted boolean,
    created_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    expires_at timestamp with time zone,
    CONSTRAINT operator_access_audit_action_check CHECK ((action = ANY (ARRAY['pro.changed'::text, 'policy.changed'::text, 'grant.changed'::text, 'account.read'::text, 'policies.read'::text])))
);

CREATE TABLE public.operator_read_audit (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    operator_user_id uuid NOT NULL,
    action text NOT NULL,
    returned_count integer NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT operator_read_audit_action_check CHECK ((action = ANY (ARRAY['directory.read'::text, 'statistics.read'::text, 'statistics.refresh'::text]))),
    CONSTRAINT operator_read_audit_returned_count_check CHECK (((returned_count >= 0) AND (returned_count <= 50)))
);

CREATE TABLE public.operator_statistics (
    identity_issuer text NOT NULL,
    counts jsonb NOT NULL,
    started_at timestamp with time zone NOT NULL,
    observed_at timestamp with time zone NOT NULL,
    CONSTRAINT operator_statistics_check CHECK ((observed_at >= started_at)),
    CONSTRAINT operator_statistics_counts_check CHECK ((jsonb_typeof(counts) = 'object'::text))
);

CREATE TABLE public.outbox_events (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    financial_space_id uuid NOT NULL,
    event_type text NOT NULL,
    schema_version integer NOT NULL,
    sequence bigint NOT NULL,
    actor_id uuid NOT NULL,
    correlation_id uuid NOT NULL,
    resource_type text NOT NULL,
    resource_id uuid NOT NULL,
    payload jsonb NOT NULL,
    occurred_at timestamp with time zone DEFAULT now() NOT NULL,
    account_resource_id uuid GENERATED ALWAYS AS (
CASE
    WHEN (resource_type = 'account'::text) THEN resource_id
    ELSE NULL::uuid
END) STORED,
    journal_entry_resource_id uuid GENERATED ALWAYS AS (
CASE
    WHEN (resource_type = 'journal_entry'::text) THEN resource_id
    ELSE NULL::uuid
END) STORED,
    asset_resource_id uuid GENERATED ALWAYS AS (
CASE
    WHEN (resource_type = 'asset'::text) THEN resource_id
    ELSE NULL::uuid
END) STORED,
    category_resource_id uuid GENERATED ALWAYS AS (
CASE
    WHEN (resource_type = 'category'::text) THEN resource_id
    ELSE NULL::uuid
END) STORED,
    tag_resource_id uuid GENERATED ALWAYS AS (
CASE
    WHEN (resource_type = 'tag'::text) THEN resource_id
    ELSE NULL::uuid
END) STORED,
    service_resource_id uuid GENERATED ALWAYS AS (
CASE
    WHEN (resource_type = 'service'::text) THEN resource_id
    ELSE NULL::uuid
END) STORED,
    wallet_resource_id uuid GENERATED ALWAYS AS (
CASE
    WHEN (resource_type = 'wallet'::text) THEN resource_id
    ELSE NULL::uuid
END) STORED,
    wallet_reference_resource_id uuid GENERATED ALWAYS AS (
CASE
    WHEN (resource_type = 'wallet_reference'::text) THEN resource_id
    ELSE NULL::uuid
END) STORED,
    service_provider_resource_id uuid GENERATED ALWAYS AS (
CASE
    WHEN (resource_type = 'service_provider'::text) THEN resource_id
    ELSE NULL::uuid
END) STORED,
    person_resource_id uuid GENERATED ALWAYS AS (
CASE
    WHEN (resource_type = 'person'::text) THEN resource_id
    ELSE NULL::uuid
END) STORED,
    transaction_field_resource_id uuid GENERATED ALWAYS AS (
CASE
    WHEN (resource_type = 'transaction_field'::text) THEN resource_id
    ELSE NULL::uuid
END) STORED,
    bank_credential_resource_id uuid GENERATED ALWAYS AS (
CASE
    WHEN (resource_type = 'bank_provider_credential'::text) THEN resource_id
    ELSE NULL::uuid
END) STORED,
    bank_authorization_ref_id uuid GENERATED ALWAYS AS (
CASE
    WHEN (resource_type = 'bank_authorization'::text) THEN resource_id
    ELSE NULL::uuid
END) STORED,
    bank_connection_ref_id uuid GENERATED ALWAYS AS (
CASE
    WHEN (resource_type = 'bank_connection'::text) THEN resource_id
    ELSE NULL::uuid
END) STORED,
    budget_resource_id uuid GENERATED ALWAYS AS (
CASE
    WHEN (resource_type = 'budget'::text) THEN resource_id
    ELSE NULL::uuid
END) STORED,
    debt_resource_id uuid GENERATED ALWAYS AS (
CASE
    WHEN (resource_type = 'debt'::text) THEN resource_id
    ELSE NULL::uuid
END) STORED,
    schedule_resource_id uuid GENERATED ALWAYS AS (
CASE
    WHEN (resource_type = 'schedule'::text) THEN resource_id
    ELSE NULL::uuid
END) STORED,
    crypto_connection_resource_id uuid GENERATED ALWAYS AS (
CASE
    WHEN (resource_type = 'crypto_connection'::text) THEN resource_id
    ELSE NULL::uuid
END) STORED,
    property_object_resource_id uuid GENERATED ALWAYS AS (
CASE
    WHEN (resource_type = 'property_object'::text) THEN resource_id
    ELSE NULL::uuid
END) STORED,
    CONSTRAINT outbox_events_schema_version_check CHECK ((schema_version = 1)),
    CONSTRAINT outbox_events_sequence_check CHECK ((sequence > 0)),
    CONSTRAINT outbox_events_variant_check CHECK (
        (((event_type = 'person.updated'::text)
            AND (resource_type = 'person'::text)
            AND (payload = ANY (ARRAY['{"state": "active", "version": 1}'::jsonb, '{"state": "archived", "version": 1}'::jsonb])))
        OR ((event_type = 'transaction_field.updated'::text)
            AND (resource_type = 'transaction_field'::text)
            AND (payload = ANY (ARRAY['{"state": "active", "version": 1}'::jsonb, '{"state": "archived", "version": 1}'::jsonb])))
        OR ((event_type = 'space.updated'::text)
            AND (resource_type = 'financial_space'::text)
            AND (resource_id = financial_space_id)
            AND (payload = '{"state": "active", "version": 1}'::jsonb))
        OR ((event_type = 'service_provider.updated'::text)
            AND (resource_type = 'service_provider'::text)
            AND (payload = ANY (ARRAY['{"state": "active", "version": 1}'::jsonb, '{"state": "archived", "version": 1}'::jsonb])))
        OR ((event_type = 'service.updated'::text)
            AND (resource_type = 'service'::text)
            AND (payload = ANY (ARRAY['{"state": "active", "version": 1}'::jsonb, '{"state": "archived", "version": 1}'::jsonb])))
        OR ((event_type = 'wallet.updated'::text)
            AND (resource_type = 'wallet'::text)
            AND (payload = ANY (ARRAY['{"state": "active", "version": 1}'::jsonb, '{"state": "archived", "version": 1}'::jsonb])))
        OR ((event_type = 'wallet_reference.updated'::text)
            AND (resource_type = 'wallet_reference'::text)
            AND (payload = ANY (ARRAY['{"state": "active", "version": 1}'::jsonb, '{"state": "archived", "version": 1}'::jsonb])))
        OR ((event_type = 'account.updated'::text)
            AND (resource_type = 'account'::text)
            AND (payload = ANY (ARRAY['{"state": "active", "version": 1}'::jsonb, '{"state": "archived", "version": 1}'::jsonb])))
        OR ((event_type = 'category.updated'::text)
            AND (resource_type = 'category'::text)
            AND (payload = ANY (ARRAY['{"state": "active", "version": 1}'::jsonb, '{"state": "archived", "version": 1}'::jsonb])))
        OR ((event_type = 'tag.updated'::text)
            AND (resource_type = 'tag'::text)
            AND (payload = ANY (ARRAY['{"state": "active", "version": 1}'::jsonb, '{"state": "archived", "version": 1}'::jsonb])))
        OR ((event_type = 'asset.updated'::text) AND (resource_type = 'asset'::text) AND (payload = '{"state": "active", "version": 1}'::jsonb))
        OR ((event_type = ANY (ARRAY['journal_entry.created'::text, 'journal_entry.updated'::text]))
            AND (resource_type = 'journal_entry'::text)
            AND (payload = '{"state": "posted", "version": 1}'::jsonb))
        OR ((event_type = 'journal_entry.deleted'::text) AND (resource_type = 'journal_entry'::text) AND (payload = '{"state": "deleted", "version": 1}'::jsonb))
        OR ((event_type = 'bank_provider_credential.created'::text) AND (resource_type = 'bank_provider_credential'::text) AND (payload = '{"state": "active", "version": 1}'::jsonb))
        OR ((((event_type = 'bank_authorization.created'::text) AND (resource_type = 'bank_authorization'::text))
        OR ((event_type = 'bank_connection.updated'::text) AND (resource_type = 'bank_connection'::text))) AND (payload = '{"state": "active", "version": 1}'::jsonb))
        OR ((event_type = 'budget.updated'::text)
            AND (resource_type = 'budget'::text)
            AND (payload = ANY (ARRAY['{"state": "active", "version": 1}'::jsonb, '{"state": "archived", "version": 1}'::jsonb])))
        OR ((event_type = 'debt.updated'::text) AND (resource_type = 'debt'::text) AND (payload = '{"state": "active", "version": 1}'::jsonb))
        OR ((event_type = 'schedule.updated'::text)
            AND (resource_type = 'schedule'::text)
            AND (payload = ANY (ARRAY['{"state": "active", "version": 1}'::jsonb, '{"state": "archived", "version": 1}'::jsonb])))
        OR ((event_type = 'rate.updated'::text)
            AND (resource_type = 'financial_space'::text)
            AND (resource_id = financial_space_id)
            AND (payload ? 'rate_version'::text)
            AND (jsonb_typeof((payload -> 'rate_version'::text)) = 'string'::text)
            AND ((payload ->> 'rate_version'::text) ~ '^[1-9][0-9]{0,18}$'::text)
            AND (payload = jsonb_build_object('version', 1, 'rate_version', (payload ->> 'rate_version'::text))))
        OR ((event_type = 'bank_provider_credential.revoked'::text) AND (resource_type = 'bank_provider_credential'::text) AND (payload = '{"state": "revoked", "version": 1}'::jsonb))
        OR ((event_type = 'debt.deleted'::text) AND (resource_type = 'debt'::text) AND (payload = '{"state": "deleted", "version": 1}'::jsonb))
        OR ((resource_type = 'crypto_connection'::text) AND (((event_type = 'crypto_connection.created'::text) AND (payload = '{"state": "active", "version": 1}'::jsonb))
        OR ((event_type = 'crypto_connection.revoked'::text) AND (payload = '{"state": "revoked", "version": 1}'::jsonb))))
        OR ((event_type = 'account.deleted'::text) AND (resource_type = 'account'::text) AND (payload = '{"state": "deleted", "version": 1}'::jsonb))
        OR ((event_type = 'crypto_connection.updated'::text) AND (resource_type = 'crypto_connection'::text) AND (payload = '{"state": "active", "version": 1}'::jsonb))
        OR ((event_type = ANY (ARRAY['property_object.created'::text, 'property_object.valued'::text]))
            AND (resource_type = 'property_object'::text)
            AND (payload = '{"state": "active", "version": 1}'::jsonb))
        OR ((event_type = 'property_object.owners_updated'::text) AND (resource_type = 'property_object'::text) AND (payload = '{"state": "active", "version": 1}'::jsonb))))
);

ALTER TABLE ONLY public.outbox_events FORCE ROW LEVEL SECURITY;

CREATE TABLE public.payer_billing_history (
    user_id uuid NOT NULL,
    space_reference uuid NOT NULL,
    customer_id text,
    subscription_id text,
    mode text NOT NULL,
    status text NOT NULL,
    paid_until timestamp with time zone,
    current_interval text,
    next_interval text,
    cancel_at_period_end boolean NOT NULL
);

ALTER TABLE ONLY public.payer_billing_history FORCE ROW LEVEL SECURITY;

CREATE TABLE public.payment_occurrences (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    financial_space_id uuid NOT NULL,
    schedule_id uuid NOT NULL,
    effective_date date NOT NULL,
    status text NOT NULL,
    journal_entry_id uuid,
    blocked_reason text,
    blocked_until timestamp with time zone,
    CONSTRAINT payment_occurrences_blocked_reason_check CHECK (((blocked_reason IS NULL) OR (blocked_reason = 'operation_limit_reached'::text))),
    CONSTRAINT payment_occurrences_check CHECK (((status = 'posted'::text) = (journal_entry_id IS NOT NULL))),
    CONSTRAINT payment_occurrences_status_check CHECK ((status = ANY (ARRAY['posted'::text, 'skipped'::text, 'blocked'::text])))
);

ALTER TABLE ONLY public.payment_occurrences FORCE ROW LEVEL SECURITY;

CREATE TABLE public.payment_schedules (
    id uuid NOT NULL,
    financial_space_id uuid NOT NULL,
    actor_id uuid NOT NULL,
    account_id uuid NOT NULL,
    category_id uuid,
    asset_id uuid NOT NULL,
    amount_atoms numeric(78,0) NOT NULL,
    decimal_places integer NOT NULL,
    template jsonb NOT NULL,
    start_date date NOT NULL,
    end_date date,
    frequency text NOT NULL,
    mode text NOT NULL,
    next_index integer NOT NULL,
    next_date date,
    archived boolean NOT NULL,
    version integer NOT NULL,
    destination_account_id uuid,
    CONSTRAINT payment_schedules_amount_atoms_check CHECK ((amount_atoms > (0)::numeric)),
    CONSTRAINT payment_schedules_check CHECK (((end_date IS NULL) OR (end_date >= start_date))),
    CONSTRAINT payment_schedules_decimal_places_check CHECK (((decimal_places >= 0) AND (decimal_places <= 30))),
    CONSTRAINT payment_schedules_frequency_check CHECK ((frequency = ANY (ARRAY['once'::text, 'daily'::text, 'weekly'::text, 'monthly'::text, 'yearly'::text]))),
    CONSTRAINT payment_schedules_kind_check CHECK ((((category_id IS NOT NULL) AND (destination_account_id IS NULL) AND (NOT (template ? 'sourceAccountId'::text))) OR ((category_id IS NULL) AND (destination_account_id IS NOT NULL) AND (template ? 'sourceAccountId'::text)))),
    CONSTRAINT payment_schedules_mode_check CHECK ((mode = ANY (ARRAY['automatic'::text, 'confirmation'::text]))),
    CONSTRAINT payment_schedules_next_index_check CHECK ((next_index >= 0)),
    CONSTRAINT payment_schedules_start_date_check CHECK ((start_date >= '0001-01-01'::date)),
    CONSTRAINT payment_schedules_template_check CHECK (((jsonb_typeof(template) = 'object'::text) AND (NOT (template ? 'amount'::text)))),
    CONSTRAINT payment_schedules_version_check CHECK ((version > 0))
);

ALTER TABLE ONLY public.payment_schedules FORCE ROW LEVEL SECURITY;

CREATE TABLE public.personal_access_tokens (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    financial_space_id uuid NOT NULL,
    public_prefix text NOT NULL,
    token_digest bytea NOT NULL,
    scopes text[] NOT NULL,
    expires_at timestamp with time zone,
    last_used_at timestamp with time zone,
    revoked_at timestamp with time zone,
    created_by uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    local_agent boolean DEFAULT false NOT NULL,
    CONSTRAINT personal_access_tokens_digest_check CHECK ((octet_length(token_digest) = 32)),
    CONSTRAINT personal_access_tokens_expiry_check CHECK (((expires_at IS NULL) OR (expires_at > created_at))),
    CONSTRAINT personal_access_tokens_local_expiry_check CHECK (((NOT local_agent) OR ((expires_at IS NOT NULL) AND (expires_at <= (created_at + '08:00:00'::interval))))),
    CONSTRAINT personal_access_tokens_prefix_check CHECK ((public_prefix ~ '^[A-Za-z0-9_-]{16}$'::text)),
    CONSTRAINT personal_access_tokens_scope_check CHECK (public.valtally_pat_scopes_valid(scopes)),
    CONSTRAINT personal_access_tokens_timestamps_check CHECK ((((last_used_at IS NULL) OR (last_used_at >= created_at)) AND ((revoked_at IS NULL) OR (revoked_at >= created_at)) AND (updated_at >= created_at)))
);

ALTER TABLE ONLY public.personal_access_tokens FORCE ROW LEVEL SECURITY;

CREATE TABLE public.plugin_access_policies (
    plugin_id text NOT NULL,
    requires_pro boolean NOT NULL,
    restricted boolean NOT NULL,
    version integer DEFAULT 1 NOT NULL,
    CONSTRAINT plugin_access_policies_plugin_id_check CHECK ((plugin_id ~ '^[a-z][a-z0-9-]{0,63}$'::text)),
    CONSTRAINT plugin_access_policies_version_check CHECK ((version > 0))
);

CREATE TABLE public.postings (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    financial_space_id uuid NOT NULL,
    journal_entry_id uuid NOT NULL,
    revision_id uuid NOT NULL,
    posting_index integer NOT NULL,
    account_id uuid NOT NULL,
    asset_id uuid NOT NULL,
    quantity numeric(78,0) NOT NULL,
    reconciliation_line_id uuid,
    reconciliation_account_visibility text GENERATED ALWAYS AS (
CASE
    WHEN (reconciliation_line_id IS NOT NULL) THEN 'user'::text
    ELSE NULL::text
END) STORED,
    CONSTRAINT postings_posting_index_check CHECK ((posting_index >= 0)),
    CONSTRAINT postings_quantity_check CHECK ((quantity <> (0)::numeric))
);

ALTER TABLE ONLY public.postings FORCE ROW LEVEL SECURITY;

CREATE TABLE public.price_observations (
    id uuid NOT NULL,
    financial_space_id uuid NOT NULL,
    base_asset_id uuid NOT NULL,
    quote_asset_id uuid NOT NULL,
    rate_atoms numeric(78,0) NOT NULL,
    rate_scale integer NOT NULL,
    observed_at timestamp with time zone NOT NULL,
    source text NOT NULL,
    priority integer NOT NULL,
    rate_version bigint NOT NULL,
    CONSTRAINT price_observations_check CHECK ((base_asset_id <> quote_asset_id)),
    CONSTRAINT price_observations_observed_at_check CHECK (isfinite(observed_at)),
    CONSTRAINT price_observations_priority_check CHECK (((priority >= 0) AND (priority <= 1000))),
    CONSTRAINT price_observations_rate_atoms_check CHECK ((rate_atoms > (0)::numeric)),
    CONSTRAINT price_observations_rate_scale_check CHECK (((rate_scale >= 0) AND (rate_scale <= 30))),
    CONSTRAINT price_observations_rate_version_check CHECK ((rate_version > 0)),
    CONSTRAINT price_observations_source_check CHECK ((source ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$'::text))
);

ALTER TABLE ONLY public.price_observations FORCE ROW LEVEL SECURITY;

CREATE TABLE public.property_objects (
    financial_space_id uuid NOT NULL,
    id uuid NOT NULL,
    name text NOT NULL,
    category text NOT NULL,
    icon text NOT NULL,
    asset_id uuid NOT NULL,
    version integer NOT NULL,
    CONSTRAINT property_objects_category_check CHECK (char_length(category) BETWEEN 1 AND 40 AND btrim(category) = category),
    CONSTRAINT property_objects_icon_check CHECK ((icon = ANY (ARRAY['house'::text, 'building'::text, 'car'::text, 'sailboat'::text, 'gem'::text, 'coins'::text, 'watch'::text, 'box'::text]))),
    CONSTRAINT property_objects_name_check CHECK (char_length(name) BETWEEN 1 AND 80 AND btrim(name) = name),
    CONSTRAINT property_objects_version_check CHECK ((version > 0))
);

ALTER TABLE ONLY public.property_objects FORCE ROW LEVEL SECURITY;

CREATE TABLE public.property_owners (
    financial_space_id uuid NOT NULL,
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    object_id uuid NOT NULL,
    person_id uuid NOT NULL
);

ALTER TABLE ONLY public.property_owners FORCE ROW LEVEL SECURITY;

CREATE TABLE public.property_valuations (
    financial_space_id uuid NOT NULL,
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    object_id uuid NOT NULL,
    effective_date date NOT NULL,
    quantity numeric(78,0) NOT NULL,
    CONSTRAINT property_valuations_quantity_check CHECK (((quantity >= (0)::numeric) AND (quantity < '1000000000000000000000000000000000000000000000000000000000000000000000000000000'::numeric)))
);

ALTER TABLE ONLY public.property_valuations FORCE ROW LEVEL SECURITY;

CREATE TABLE public.rate_versions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    financial_space_id uuid NOT NULL,
    version bigint NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT rate_versions_version_check CHECK ((version > 0))
);

ALTER TABLE ONLY public.rate_versions FORCE ROW LEVEL SECURITY;

CREATE TABLE public.retail_receipt_links (
    financial_space_id uuid NOT NULL,
    source text NOT NULL,
    source_id text NOT NULL,
    input_digest text NOT NULL,
    journal_entry_id uuid NOT NULL,
    revision_id uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT retail_receipt_links_input_digest_check CHECK ((input_digest ~ '^[a-f0-9]{64}$'::text)),
    CONSTRAINT retail_receipt_links_source_check CHECK ((source = 'carrefour.fr'::text)),
    CONSTRAINT retail_receipt_links_source_id_check CHECK ((source_id ~ '^[a-f0-9]{64}$'::text))
);

ALTER TABLE ONLY public.retail_receipt_links FORCE ROW LEVEL SECURITY;

CREATE TABLE public.schema_migrations (
    version integer NOT NULL,
    name text NOT NULL,
    checksum text NOT NULL,
    applied_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT schema_migrations_checksum_check CHECK ((checksum <> ''::text)),
    CONSTRAINT schema_migrations_name_check CHECK ((name <> ''::text)),
    CONSTRAINT schema_migrations_version_check CHECK ((version > 0))
);

CREATE TABLE public.server_integration_events (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    actor_id uuid NOT NULL,
    integration_id text NOT NULL,
    mode text NOT NULL,
    version integer NOT NULL,
    changed_fields text[] NOT NULL,
    created_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    CONSTRAINT server_integration_events_mode_check CHECK ((mode = ANY (ARRAY['environment'::text, 'configured'::text, 'disabled'::text])))
);

CREATE TABLE public.server_integrations (
    integration_id text NOT NULL,
    mode text NOT NULL,
    ciphertext text,
    version integer NOT NULL,
    updated_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    CONSTRAINT server_integrations_check CHECK (((mode <> 'configured'::text) OR (ciphertext IS NOT NULL))),
    CONSTRAINT server_integrations_check1 CHECK (((mode <> 'environment'::text) OR (ciphertext IS NULL))),
    CONSTRAINT server_integrations_integration_id_check CHECK ((integration_id ~ '^[a-z][a-z0-9-]{0,63}$'::text)),
    CONSTRAINT server_integrations_mode_check CHECK ((mode = ANY (ARRAY['environment'::text, 'configured'::text, 'disabled'::text]))),
    CONSTRAINT server_integrations_version_check CHECK ((version > 0))
);

CREATE TABLE public.service_providers (
    id uuid NOT NULL,
    financial_space_id uuid NOT NULL,
    name text NOT NULL,
    kind text NOT NULL,
    archived boolean DEFAULT false NOT NULL,
    version integer DEFAULT 1 NOT NULL,
    CONSTRAINT service_providers_kind_check CHECK ((kind = ANY (ARRAY['bank'::text, 'exchange'::text, 'fintech'::text, 'other'::text]))),
    CONSTRAINT service_providers_name_check CHECK (((length(btrim(name)) >= 1) AND (length(btrim(name)) <= 80))),
    CONSTRAINT service_providers_version_check CHECK ((version > 0))
);

ALTER TABLE ONLY public.service_providers FORCE ROW LEVEL SECURITY;

CREATE TABLE public.sessions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    token_hash text NOT NULL,
    csrf_token_hash text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    last_seen_at timestamp with time zone DEFAULT now() NOT NULL,
    absolute_expires_at timestamp with time zone NOT NULL,
    revoked_at timestamp with time zone,
    recent_password_authenticated_at timestamp with time zone,
    identity_issuer text,
    identity_session_id text,
    identity_authenticated_at timestamp with time zone,
    recent_identity_authenticated_at timestamp with time zone,
    verified_email text,
    CONSTRAINT sessions_identity_check CHECK ((((identity_issuer IS NULL) AND (identity_session_id IS NULL) AND (identity_authenticated_at IS NULL) AND (recent_identity_authenticated_at IS NULL)) OR ((identity_issuer IS NOT NULL) AND (identity_session_id IS NOT NULL) AND ((length(identity_session_id) >= 1) AND (length(identity_session_id) <= 255)) AND (identity_authenticated_at IS NOT NULL) AND (recent_password_authenticated_at IS NULL)))),
    CONSTRAINT sessions_verified_email_check CHECK (((verified_email IS NULL) OR ((identity_issuer IS NOT NULL) AND ((length(verified_email) >= 3) AND (length(verified_email) <= 254)))))
);

CREATE TABLE public.setup_secrets (
    id boolean DEFAULT true NOT NULL,
    secret_hash text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT setup_secrets_id_check CHECK (id)
);

CREATE TABLE public.space_access_events (
    financial_space_id uuid NOT NULL,
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    invitation_id uuid,
    actor_id uuid NOT NULL,
    kind text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    target_user_id uuid,
    access_id uuid,
    CONSTRAINT space_access_events_kind_check CHECK ((kind = ANY (ARRAY['invited'::text, 'accepted'::text, 'revoked'::text, 'resent'::text, 'member_revoked'::text]))),
    CONSTRAINT space_access_events_shape_check CHECK ((((kind = 'member_revoked'::text) AND (invitation_id IS NULL) AND (target_user_id IS NOT NULL) AND (access_id IS NOT NULL)) OR ((kind <> 'member_revoked'::text) AND (invitation_id IS NOT NULL) AND (target_user_id IS NULL) AND (access_id IS NULL))))
);

ALTER TABLE ONLY public.space_access_events FORCE ROW LEVEL SECURITY;

CREATE TABLE public.space_billing (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    financial_space_id uuid NOT NULL,
    payer_id uuid NOT NULL,
    customer_attempt uuid DEFAULT gen_random_uuid() NOT NULL,
    customer_id text,
    subscription_id text,
    created_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    checkout_attempt uuid,
    checkout_started_at timestamp with time zone,
    checkout_id text,
    offer_key text,
    offer_price_id text,
    offer_amount text,
    offer_currency text,
    offer_interval text,
    mode text NOT NULL,
    status text DEFAULT 'none'::text NOT NULL,
    paid_from timestamp with time zone,
    paid_until timestamp with time zone,
    entitlement_state text DEFAULT 'none'::text NOT NULL,
    current_interval text,
    next_interval text,
    cancel_at_period_end boolean DEFAULT false NOT NULL,
    action_attempt uuid,
    action_kind text,
    action_started_at timestamp with time zone,
    updated_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    checkout_locale text,
    CONSTRAINT space_billing_check CHECK (((checkout_attempt IS NULL) = (checkout_started_at IS NULL))),
    CONSTRAINT space_billing_check1 CHECK (((checkout_id IS NULL) OR (checkout_attempt IS NOT NULL))),
    CONSTRAINT space_billing_check2 CHECK (((action_attempt IS NULL) = (action_kind IS NULL))),
    CONSTRAINT space_billing_check3 CHECK (((action_attempt IS NULL) = (action_started_at IS NULL))),
    CONSTRAINT space_billing_check4 CHECK (((paid_until IS NULL) OR ((paid_from IS NOT NULL) AND (paid_until > paid_from)))),
    CONSTRAINT space_billing_checkout_locale_check CHECK ((checkout_locale = ANY (ARRAY['en'::text, 'ru'::text, 'fr'::text]))),
    CONSTRAINT space_billing_current_interval_check CHECK ((current_interval = ANY (ARRAY['month'::text, 'year'::text]))),
    CONSTRAINT space_billing_entitlement_state_check CHECK ((entitlement_state = ANY (ARRAY['none'::text, 'confirmed'::text, 'suspended'::text, 'revoked'::text]))),
    CONSTRAINT space_billing_mode_check CHECK ((mode = ANY (ARRAY['test'::text, 'live'::text]))),
    CONSTRAINT space_billing_next_interval_check CHECK ((next_interval = ANY (ARRAY['month'::text, 'year'::text]))),
    CONSTRAINT space_billing_offer_interval_check CHECK ((offer_interval = ANY (ARRAY['month'::text, 'year'::text]))),
    CONSTRAINT space_billing_offer_key_check CHECK ((offer_key = ANY (ARRAY['monthly'::text, 'yearly'::text])))
);

ALTER TABLE ONLY public.space_billing FORCE ROW LEVEL SECURITY;

CREATE TABLE public.space_billing_events (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    financial_space_id uuid NOT NULL,
    event_id text NOT NULL,
    actor_id uuid NOT NULL,
    action text NOT NULL,
    created_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL
);

ALTER TABLE ONLY public.space_billing_events FORCE ROW LEVEL SECURITY;

CREATE TABLE public.space_event_sequences (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    financial_space_id uuid NOT NULL,
    last_sequence bigint NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT space_event_sequences_last_sequence_check CHECK ((last_sequence > 0))
);

ALTER TABLE ONLY public.space_event_sequences FORCE ROW LEVEL SECURITY;

CREATE TABLE public.space_invitations (
    financial_space_id uuid NOT NULL,
    id uuid NOT NULL,
    recipient_email text NOT NULL,
    created_by uuid NOT NULL,
    created_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    expires_at timestamp with time zone DEFAULT (now() + '7 days'::interval) NOT NULL,
    revoked_at timestamp with time zone,
    accepted_by uuid,
    accepted_at timestamp with time zone,
    last_sent_at timestamp with time zone DEFAULT now() NOT NULL,
    send_count integer DEFAULT 1 NOT NULL,
    delivery text DEFAULT 'pending'::text NOT NULL,
    CONSTRAINT space_invitations_check CHECK (((accepted_by IS NULL) = (accepted_at IS NULL))),
    CONSTRAINT space_invitations_check1 CHECK (((revoked_at IS NULL) OR (accepted_at IS NULL))),
    CONSTRAINT space_invitations_delivery_check CHECK ((delivery = ANY (ARRAY['pending'::text, 'sent'::text, 'failed'::text]))),
    CONSTRAINT space_invitations_recipient_email_check CHECK (((length(recipient_email) >= 3) AND (length(recipient_email) <= 254))),
    CONSTRAINT space_invitations_send_count_check CHECK (((send_count >= 1) AND (send_count <= 5)))
);

ALTER TABLE ONLY public.space_invitations FORCE ROW LEVEL SECURITY;

CREATE TABLE public.space_ownership_events (
    financial_space_id uuid NOT NULL,
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    actor_id uuid NOT NULL,
    successor_id uuid NOT NULL,
    created_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL
);

ALTER TABLE ONLY public.space_ownership_events FORCE ROW LEVEL SECURITY;

CREATE TABLE public.space_plan_events (
    financial_space_id uuid NOT NULL,
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    actor_id uuid NOT NULL,
    action text NOT NULL,
    enabled boolean NOT NULL,
    expires_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL
);

ALTER TABLE ONLY public.space_plan_events FORCE ROW LEVEL SECURITY;

CREATE TABLE public.space_plans (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    financial_space_id uuid NOT NULL,
    trial_started_at timestamp with time zone NOT NULL,
    trial_ends_at timestamp with time zone NOT NULL,
    complimentary_pro boolean DEFAULT false NOT NULL,
    complimentary_until timestamp with time zone,
    version integer DEFAULT 0 NOT NULL,
    CONSTRAINT space_plans_check CHECK ((trial_ends_at >= trial_started_at))
);

ALTER TABLE ONLY public.space_plans FORCE ROW LEVEL SECURITY;

CREATE TABLE public.tags (
    id uuid NOT NULL,
    financial_space_id uuid NOT NULL,
    name text NOT NULL,
    archived_at timestamp with time zone,
    version integer DEFAULT 1 NOT NULL,
    CONSTRAINT tags_name_check CHECK (((octet_length(name) >= 1) AND (octet_length(name) <= 65536))),
    CONSTRAINT tags_version_check CHECK ((version > 0))
);

ALTER TABLE ONLY public.tags FORCE ROW LEVEL SECURITY;

CREATE TABLE public.trading_accounts (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    financial_space_id uuid NOT NULL,
    asset_id uuid NOT NULL,
    account_id uuid NOT NULL,
    account_visibility text GENERATED ALWAYS AS ('system'::text) STORED,
    account_system_purpose text GENERATED ALWAYS AS ('trading'::text) STORED,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

ALTER TABLE ONLY public.trading_accounts FORCE ROW LEVEL SECURITY;

CREATE TABLE public.transaction_field_options (
    id uuid NOT NULL,
    financial_space_id uuid NOT NULL,
    field_id uuid NOT NULL,
    name text NOT NULL,
    archived boolean DEFAULT false NOT NULL,
    CONSTRAINT transaction_field_options_name_check CHECK (((length(btrim(name)) >= 1) AND (length(btrim(name)) <= 80)))
);

ALTER TABLE ONLY public.transaction_field_options FORCE ROW LEVEL SECURITY;

CREATE TABLE public.transaction_fields (
    id uuid NOT NULL,
    financial_space_id uuid NOT NULL,
    name text NOT NULL,
    kind text DEFAULT 'single_choice'::text NOT NULL,
    applies_to text[] NOT NULL,
    archived boolean DEFAULT false NOT NULL,
    version integer NOT NULL,
    CONSTRAINT transaction_fields_applies_to_check CHECK (((cardinality(applies_to) >= 1) AND (cardinality(applies_to) <= 3) AND (applies_to <@ ARRAY['expense'::text, 'income'::text, 'transfer'::text]))),
    CONSTRAINT transaction_fields_kind_check CHECK ((kind = 'single_choice'::text)),
    CONSTRAINT transaction_fields_name_check CHECK (((length(btrim(name)) >= 1) AND (length(btrim(name)) <= 80))),
    CONSTRAINT transaction_fields_version_check CHECK ((version > 0))
);

ALTER TABLE ONLY public.transaction_fields FORCE ROW LEVEL SECURITY;

CREATE TABLE public.user_plugin_events (
    user_id uuid NOT NULL,
    plugin_id text NOT NULL,
    version integer NOT NULL,
    enabled boolean NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

ALTER TABLE ONLY public.user_plugin_events FORCE ROW LEVEL SECURITY;

CREATE TABLE public.user_plugins (
    user_id uuid NOT NULL,
    plugin_id text NOT NULL,
    enabled boolean NOT NULL,
    version integer DEFAULT 1 NOT NULL,
    CONSTRAINT user_plugins_plugin_id_check CHECK ((plugin_id ~ '^[a-z][a-z0-9-]{0,63}$'::text)),
    CONSTRAINT user_plugins_version_check CHECK ((version > 0))
);

ALTER TABLE ONLY public.user_plugins FORCE ROW LEVEL SECURITY;

CREATE TABLE public.user_preferences (
    user_id uuid NOT NULL,
    ui_locale text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    version integer DEFAULT 1 NOT NULL,
    transaction_itemization boolean DEFAULT false NOT NULL,
    quick_undo boolean DEFAULT false NOT NULL,
    journal_url_state boolean DEFAULT false NOT NULL,
    category_appearance boolean DEFAULT false NOT NULL,
    historical_rates boolean DEFAULT false NOT NULL,
    fx_fees boolean DEFAULT false NOT NULL,
    report_presets jsonb DEFAULT '[]'::jsonb NOT NULL,
    appearance jsonb,
    budget_baseline text,
    space_displays jsonb DEFAULT '{}'::jsonb NOT NULL,
    CONSTRAINT user_preferences_appearance_check CHECK (
        ((appearance IS NULL)
        OR COALESCE(((jsonb_typeof(appearance) = 'object'::text)
            AND (appearance ?& ARRAY['mode'::text,
                'theme'::text,
                'layout'::text])
            AND ((appearance - ARRAY['mode'::text,
                'theme'::text,
                'layout'::text]) = '{}'::jsonb)
            AND ((appearance ->> 'mode'::text) = ANY (ARRAY['system'::text,
                'light'::text,
                'dark'::text]))
            AND ((appearance ->> 'theme'::text) = ANY (ARRAY['leaf'::text,
                'indigo'::text]))
            AND ((appearance ->> 'layout'::text) = ANY (ARRAY['journal'::text, 'summary-first'::text]))), false))),
    CONSTRAINT user_preferences_budget_baseline_check CHECK ((budget_baseline = ANY (ARRAY['even'::text, 'payments'::text]))),
    CONSTRAINT user_preferences_report_presets_check CHECK (((jsonb_typeof(report_presets) = 'array'::text) AND (jsonb_array_length(report_presets) <= 30) AND (octet_length((report_presets)::text) <= 65536))),
    CONSTRAINT user_preferences_space_displays_check CHECK ((jsonb_typeof(space_displays) = 'object'::text)),
    CONSTRAINT user_preferences_version_check CHECK ((version > 0))
);

CREATE TABLE public.users (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    username text NOT NULL,
    password_hash text,
    is_owner boolean NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    identity_issuer text,
    identity_subject text,
    deleted_at timestamp with time zone,
    deleted_identity_digest text,
    CONSTRAINT users_deleted_identity_digest_check CHECK ((deleted_identity_digest ~ '^[0-9a-f]{64}$'::text)),
    CONSTRAINT users_identity_kind_check CHECK (
        (((deleted_at IS NOT NULL) AND (password_hash IS NULL) AND (identity_issuer IS NULL) AND (identity_subject IS NULL))
        OR ((deleted_at IS NULL) AND (((identity_issuer IS NULL) AND (identity_subject IS NULL) AND (password_hash IS NOT NULL))
        OR ((identity_issuer IS NOT NULL)
            AND ((length(identity_issuer) >= 1)
            AND (length(identity_issuer) <= 2048))
            AND (identity_subject IS NOT NULL)
            AND ((length(identity_subject) >= 1)
            AND (length(identity_subject) <= 255))
            AND (password_hash IS NULL)
            AND (NOT is_owner)))))),
    CONSTRAINT users_password_hash_check CHECK ((password_hash ~~ '$argon2id$%'::text))
);

CREATE TABLE public.wallet_owners (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    financial_space_id uuid NOT NULL,
    wallet_id uuid NOT NULL,
    person_id uuid NOT NULL
);

ALTER TABLE ONLY public.wallet_owners FORCE ROW LEVEL SECURITY;

CREATE TABLE public.wallet_references (
    id uuid NOT NULL,
    financial_space_id uuid NOT NULL,
    name text NOT NULL,
    archived boolean DEFAULT false NOT NULL,
    version integer DEFAULT 1 NOT NULL,
    wallet_id uuid NOT NULL,
    kind text NOT NULL,
    network text,
    address text,
    last_four text,
    CONSTRAINT wallet_references_check CHECK ((((kind = 'address'::text) AND (network ~ '^[a-z0-9][a-z0-9._-]{0,63}$'::text) AND (network IS NOT NULL) AND (address IS NOT NULL) AND ((length(btrim(address)) >= 1) AND (length(btrim(address)) <= 256)) AND (last_four IS NULL)) OR ((kind = 'card'::text) AND (network IS NULL) AND (address IS NULL) AND ((last_four IS NULL) OR (last_four ~ '^[0-9]{4}$'::text))))),
    CONSTRAINT wallet_references_kind_check CHECK ((kind = ANY (ARRAY['address'::text, 'card'::text]))),
    CONSTRAINT wallet_references_name_check CHECK (((length(btrim(name)) >= 1) AND (length(btrim(name)) <= 80))),
    CONSTRAINT wallet_references_version_check CHECK ((version > 0))
);

ALTER TABLE ONLY public.wallet_references FORCE ROW LEVEL SECURITY;

CREATE TABLE public.wallets (
    id uuid NOT NULL,
    financial_space_id uuid NOT NULL,
    name text NOT NULL,
    archived boolean DEFAULT false NOT NULL,
    version integer DEFAULT 1 NOT NULL,
    service_id uuid,
    kind text NOT NULL,
    CONSTRAINT wallets_check CHECK (((kind <> ALL (ARRAY['custodial'::text, 'bank'::text])) OR (service_id IS NOT NULL))),
    CONSTRAINT wallets_check1 CHECK (((kind <> ALL (ARRAY['self_custody'::text, 'cash'::text])) OR (service_id IS NULL))),
    CONSTRAINT wallets_kind_check CHECK ((kind = ANY (ARRAY['custodial'::text, 'self_custody'::text, 'bank'::text, 'cash'::text, 'other'::text]))),
    CONSTRAINT wallets_name_check CHECK (((length(btrim(name)) >= 1) AND (length(btrim(name)) <= 80))),
    CONSTRAINT wallets_version_check CHECK ((version > 0))
);

ALTER TABLE ONLY public.wallets FORCE ROW LEVEL SECURITY;

-- Context, access and integrity functions

CREATE FUNCTION public.valtally_accept_space_invitation(actor uuid, session uuid, space uuid, invitation uuid) RETURNS text
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public'
    AS $$
DECLARE invite public.space_invitations%ROWTYPE; membership public.financial_space_members%ROWTYPE; email text;
BEGIN
  IF actor IS DISTINCT FROM public.valtally_actor_context() OR space IS DISTINCT FROM public.valtally_space_context()
    THEN RETURN 'authentication_required'; END IF;
  PERFORM id FROM public.users WHERE id=actor AND deleted_at IS NULL FOR SHARE;
  IF NOT FOUND THEN RETURN 'authentication_required'; END IF;
  SELECT lower(trim(verified_email)) INTO email FROM public.sessions
    WHERE id=session AND user_id=actor AND revoked_at IS NULL AND identity_issuer IS NOT NULL
      AND absolute_expires_at>clock_timestamp() AND last_seen_at>clock_timestamp()-interval '24 hours' FOR SHARE;
  IF NOT FOUND OR email IS NULL OR email IS DISTINCT FROM current_setting('valtally.invitee_email',true)
    THEN RETURN 'authentication_required'; END IF;
  -- Provisioning uses this actor lock to bound the number of active spaces.
  PERFORM pg_advisory_xact_lock(hashtextextended('space:' || actor::text,0));
  PERFORM id FROM public.financial_spaces WHERE id=space AND archived_at IS NULL FOR NO KEY UPDATE;
  IF NOT FOUND THEN RETURN 'not_found'; END IF;
  SELECT * INTO invite FROM public.space_invitations
    WHERE financial_space_id=space AND id=invitation AND recipient_email=email AND revoked_at IS NULL FOR UPDATE;
  IF NOT FOUND OR (invite.accepted_by IS NOT NULL AND invite.accepted_by<>actor) THEN RETURN 'not_found'; END IF;
  SELECT * INTO membership FROM public.financial_space_members
    WHERE financial_space_id=space AND user_id=actor FOR NO KEY UPDATE;
  -- Old acceptance replay is read-only. It can never revive a departed grant.
  IF invite.accepted_by=actor THEN
    IF membership.id IS NULL OR membership.departed_at IS NOT NULL THEN RETURN 'not_found'; END IF;
    RETURN 'accepted';
  END IF;
  IF invite.expires_at<=clock_timestamp() THEN RETURN 'not_found'; END IF;
  IF membership.departed_at IS NOT NULL AND invite.created_at<=membership.departed_at THEN RETURN 'not_found'; END IF;
  IF membership.id IS NULL OR membership.departed_at IS NOT NULL THEN
    IF (SELECT count(*) FROM public.financial_space_members WHERE user_id=actor AND departed_at IS NULL)>=100
      OR (SELECT count(*) FROM public.financial_space_members WHERE financial_space_id=space AND departed_at IS NULL)>=100
      THEN RETURN 'invitation_limit'; END IF;
    IF membership.id IS NULL THEN
      INSERT INTO public.financial_space_members(financial_space_id,user_id,role) VALUES(space,actor,'editor');
    ELSE
      UPDATE public.financial_space_members SET departed_at=NULL,access_id=gen_random_uuid(),role='editor'
        WHERE financial_space_id=space AND user_id=actor;
    END IF;
  END IF;
  UPDATE public.space_invitations SET accepted_by=actor,accepted_at=clock_timestamp()
    WHERE financial_space_id=space AND id=invitation;
  INSERT INTO public.space_access_events(financial_space_id,invitation_id,actor_id,kind)
    VALUES(space,invitation,actor,'accepted');
  RETURN 'accepted';
END $$;

CREATE FUNCTION public.valtally_account_usage_reason(space uuid, account uuid) RETURNS text
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public'
    AS $$
BEGIN
  IF space IS DISTINCT FROM public.valtally_space_context()
    OR NOT EXISTS (SELECT 1 FROM public.financial_space_members WHERE financial_space_id=space
      AND user_id=public.valtally_actor_context() AND departed_at IS NULL)
    OR NOT EXISTS (SELECT 1 FROM public.accounts WHERE financial_space_id=space AND id=account AND deleted_at IS NULL)
    THEN RETURN 'linked'; END IF;
  IF EXISTS (SELECT 1 FROM public.postings WHERE financial_space_id=space AND account_id=account)
    OR EXISTS (SELECT 1 FROM public.journal_entries WHERE financial_space_id=space AND opening_account_id=account)
    OR EXISTS (SELECT 1 FROM public.journal_entry_revisions WHERE financial_space_id=space
      AND (opening_account_id=account OR transfer_source_account_id=account OR transfer_destination_account_id=account))
    THEN RETURN 'history'; END IF;
  IF EXISTS (SELECT 1 FROM public.crypto_account_bindings WHERE financial_space_id=space AND account_id=account) OR EXISTS (SELECT 1 FROM public.bank_account_links WHERE financial_space_id=space AND account_id=account)
    OR EXISTS (SELECT 1 FROM public.bank_history_links WHERE financial_space_id=space AND account_id=account)
    OR EXISTS (SELECT 1 FROM public.import_resource_mappings WHERE financial_space_id=space AND account_id=account)
    OR EXISTS (SELECT 1 FROM public.debts WHERE financial_space_id=space AND account_id=account)
    OR EXISTS (SELECT 1 FROM public.payment_schedules WHERE financial_space_id=space AND (account_id=account OR destination_account_id=account))
    THEN RETURN 'linked'; END IF;
  RETURN NULL;
END $$;

CREATE FUNCTION public.valtally_actor_context() RETURNS uuid
    LANGUAGE sql STABLE PARALLEL SAFE
    AS $$ SELECT nullif(current_setting('valtally.actor_id', true), '')::uuid $$;

CREATE FUNCTION public.valtally_archive_space_billing(space uuid) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public'
    AS $$
DECLARE actor uuid := public.valtally_actor_context(); payer uuid;
BEGIN
  IF space IS DISTINCT FROM public.valtally_space_context() OR NOT EXISTS (
    SELECT 1 FROM public.financial_space_members WHERE financial_space_id=space AND user_id=actor AND role='owner' AND departed_at IS NULL
  ) THEN RAISE EXCEPTION 'space_billing_archive_forbidden'; END IF;
  SELECT payer_id INTO payer FROM public.space_billing WHERE financial_space_id=space;
  IF payer IS NULL THEN RETURN; END IF;
  PERFORM set_config('valtally.actor_id',payer::text,true);
  INSERT INTO public.payer_billing_history(user_id,space_reference,customer_id,subscription_id,mode,status,paid_until,current_interval,next_interval,cancel_at_period_end)
    SELECT payer_id,financial_space_id,customer_id,subscription_id,mode,status,paid_until,current_interval,next_interval,cancel_at_period_end FROM public.space_billing WHERE financial_space_id=space
    ON CONFLICT(user_id,space_reference) DO UPDATE SET customer_id=EXCLUDED.customer_id,subscription_id=EXCLUDED.subscription_id,mode=EXCLUDED.mode,status=EXCLUDED.status,paid_until=EXCLUDED.paid_until,current_interval=EXCLUDED.current_interval,next_interval=EXCLUDED.next_interval,cancel_at_period_end=EXCLUDED.cancel_at_period_end;
  PERFORM set_config('valtally.actor_id',actor::text,true);
END $$;

CREATE FUNCTION public.valtally_check_category_parent() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog', 'public'
    AS $$
DECLARE
 ancestor_id uuid := NEW.parent_id;
 ancestor_parent uuid;
 ancestor_direction text;
 ancestor_depth integer := 0;
 subtree_height integer;
 visited uuid[] := ARRAY[NEW.id];
BEGIN
 WHILE ancestor_id IS NOT NULL LOOP
  IF ancestor_id = ANY(visited) THEN
   RAISE EXCEPTION 'category cycle' USING ERRCODE='23514';
  END IF;
  visited := array_append(visited, ancestor_id);
  ancestor_depth := ancestor_depth + 1;
  IF ancestor_depth >= 4 THEN
   RAISE EXCEPTION 'category depth exceeded' USING ERRCODE='23514';
  END IF;
  SELECT parent_id, direction INTO ancestor_parent, ancestor_direction
   FROM public.categories WHERE financial_space_id=NEW.financial_space_id AND id=ancestor_id;
  IF NOT FOUND OR ancestor_direction <> NEW.direction THEN
   RAISE EXCEPTION 'invalid category parent' USING ERRCODE='23514';
  END IF;
  ancestor_id := ancestor_parent;
 END LOOP;
 WITH RECURSIVE descendants AS (
  SELECT NEW.id AS id, 1 AS depth
  UNION ALL
  SELECT c.id, d.depth + 1 FROM public.categories c JOIN descendants d ON c.parent_id=d.id
   WHERE c.financial_space_id=NEW.financial_space_id AND d.depth < 5
 ) SELECT max(depth) INTO subtree_height FROM descendants;
 IF ancestor_depth + subtree_height > 4 THEN
  RAISE EXCEPTION 'category depth exceeded' USING ERRCODE='23514';
 END IF;
 IF EXISTS (SELECT 1 FROM public.categories c
   WHERE c.financial_space_id=NEW.financial_space_id AND c.parent_id=NEW.id
     AND c.direction <> NEW.direction) THEN
  RAISE EXCEPTION 'invalid category direction' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $$;

CREATE FUNCTION public.valtally_delete_account(actor uuid, session uuid, billing_supported boolean) RETURNS text
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public'
    AS $$
DECLARE account public.users%ROWTYPE; membership record; other_members bigint; customer text; member_role text; member_departed timestamptz; customers text[];
BEGIN
  IF actor IS DISTINCT FROM public.valtally_actor_context() THEN RETURN 'authentication_required'; END IF;
  SELECT * INTO account FROM public.users WHERE id=actor AND deleted_at IS NULL;
  IF NOT FOUND THEN RETURN 'authentication_required'; END IF;
  IF account.identity_subject IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtextextended(jsonb_build_array(account.identity_issuer,'subject',account.identity_subject)::text,0));
  END IF;
  SELECT * INTO account FROM public.users WHERE id=actor AND deleted_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN RETURN 'authentication_required'; END IF;
  PERFORM id FROM public.sessions WHERE id=session AND user_id=actor AND revoked_at IS NULL
    AND absolute_expires_at > clock_timestamp() AND last_seen_at > clock_timestamp() - interval '24 hours'
    AND COALESCE(recent_identity_authenticated_at, recent_password_authenticated_at) > clock_timestamp() - interval '15 minutes'
    FOR UPDATE;
  IF NOT FOUND THEN RETURN 'recent_authentication_required'; END IF;
  SELECT customer_id INTO customer FROM public.account_billing WHERE user_id=actor FOR UPDATE;
  IF customer IS NOT NULL AND NOT billing_supported THEN RETURN 'account_deletion_unavailable'; END IF;
  IF EXISTS (SELECT 1 FROM public.account_billing WHERE user_id=actor
    AND (customer_id IS NULL OR status NOT IN ('none','canceled') OR checkout_attempt IS NOT NULL OR checkout_id IS NOT NULL))
    THEN RETURN 'account_deletion_billing_active'; END IF;
  SELECT array_agg(DISTINCT id) INTO customers FROM (
    SELECT customer_id AS id FROM public.space_billing WHERE payer_id=actor AND customer_id IS NOT NULL
    UNION SELECT customer_id AS id FROM public.payer_billing_history WHERE user_id=actor AND customer_id IS NOT NULL
  ) ids;
  customers := COALESCE(customers,'{}');
  IF cardinality(customers)>0 AND NOT billing_supported THEN RETURN 'account_deletion_unavailable'; END IF;
  IF EXISTS (SELECT 1 FROM public.space_billing WHERE payer_id=actor AND
    (customer_id IS NULL OR checkout_attempt IS NOT NULL OR action_attempt IS NOT NULL OR
     (status NOT IN ('none','canceled') AND NOT cancel_at_period_end))) THEN RETURN 'account_deletion_billing_active'; END IF;
  -- Lock all roots in stable order before making any destructive change. Invitation
  -- acceptance and transfer use the same root lock; member insertion locks this actor.
  FOR membership IN SELECT financial_space_id, role, departed_at FROM public.financial_space_members
    WHERE user_id=actor ORDER BY financial_space_id LOOP
    PERFORM set_config('valtally.space_id',membership.financial_space_id::text,true);
    PERFORM id FROM public.financial_spaces WHERE id=membership.financial_space_id FOR UPDATE;
    -- The cursor may have waited behind a transfer. Decide from the locked,
    -- current membership instead of the pre-lock role captured by that cursor.
    SELECT role, departed_at INTO member_role, member_departed FROM public.financial_space_members
      WHERE financial_space_id=membership.financial_space_id AND user_id=actor FOR UPDATE;
    IF NOT FOUND THEN RETURN 'account_deletion_transfer_required'; END IF;
    -- Departed actors retain their financial identity, but their secrets must still
    -- be cleared without imposing ownership transfer or erasing the shared space.
    IF member_departed IS NOT NULL THEN CONTINUE; END IF;
    SELECT count(*) INTO other_members FROM public.financial_space_members
      WHERE financial_space_id=membership.financial_space_id AND user_id<>actor AND departed_at IS NULL;
    IF member_role='owner' AND EXISTS(SELECT 1 FROM public.space_billing WHERE financial_space_id=membership.financial_space_id AND
      (customer_id IS NULL OR checkout_attempt IS NOT NULL OR action_attempt IS NOT NULL OR
       (status NOT IN ('none','canceled') AND NOT cancel_at_period_end))) THEN RETURN 'account_deletion_billing_active'; END IF;
    IF member_role='owner' AND other_members>0 THEN RETURN 'account_deletion_transfer_required'; END IF;
    IF member_role<>'owner' AND other_members=0 THEN RETURN 'account_deletion_transfer_required'; END IF;
  END LOOP;
  SET CONSTRAINTS ALL DEFERRED;
  FOR membership IN SELECT financial_space_id, role, departed_at FROM public.financial_space_members
    WHERE user_id=actor ORDER BY financial_space_id LOOP
    PERFORM set_config('valtally.space_id',membership.financial_space_id::text,true);
    IF membership.role='owner' AND membership.departed_at IS NULL THEN
      PERFORM set_config('valtally.actor_id',payer_id::text,true) FROM public.space_billing WHERE financial_space_id=membership.financial_space_id;
      INSERT INTO public.payer_billing_history(user_id,space_reference,customer_id,subscription_id,mode,status,paid_until,current_interval,next_interval,cancel_at_period_end)
        SELECT payer_id,financial_space_id,customer_id,subscription_id,mode,status,paid_until,current_interval,next_interval,cancel_at_period_end FROM public.space_billing WHERE financial_space_id=membership.financial_space_id
        ON CONFLICT(user_id,space_reference) DO NOTHING;
      PERFORM set_config('valtally.actor_id',actor::text,true);
      DELETE FROM public.financial_spaces WHERE id=membership.financial_space_id;
    ELSE
      PERFORM public.valtally_ingestion_close_actor(actor,membership.financial_space_id);
      UPDATE public.personal_access_tokens SET revoked_at=COALESCE(revoked_at,clock_timestamp())
        WHERE financial_space_id=membership.financial_space_id AND created_by=actor;
      UPDATE public.ai_connections SET revoked_at=COALESCE(revoked_at,clock_timestamp())
        WHERE financial_space_id=membership.financial_space_id AND actor_id=actor;
      UPDATE public.financial_space_members SET departed_at=COALESCE(departed_at,clock_timestamp())
        WHERE financial_space_id=membership.financial_space_id AND user_id=actor;
    END IF;
  END LOOP;
  INSERT INTO public.account_deletion_jobs(user_id,issuer,subject,customer_id,billing_customers,completed_at)
    VALUES(actor,account.identity_issuer,account.identity_subject,customer,customers,
      CASE WHEN account.identity_subject IS NULL AND customer IS NULL AND cardinality(customers)=0 THEN clock_timestamp() END);
  UPDATE public.account_billing SET customer_id=NULL,checkout_attempt=NULL,checkout_started_at=NULL,checkout_id=NULL,
    subscription_id=NULL,status='none',paid_until=NULL,cancel_at_period_end=false WHERE user_id=actor;
  DELETE FROM public.sessions WHERE user_id=actor;
  DELETE FROM public.user_preferences WHERE user_id=actor;
  DELETE FROM public.user_plugin_events WHERE user_id=actor;
  DELETE FROM public.user_plugins WHERE user_id=actor;
  UPDATE public.users SET deleted_at=clock_timestamp(), username='deleted_' || replace(actor::text,'-',''),
    password_hash=NULL, identity_issuer=NULL, identity_subject=NULL, deleted_identity_digest=CASE WHEN account.identity_subject IS NOT NULL THEN
      encode(sha256(convert_to(account.identity_issuer,'UTF8') || decode('00','hex') || convert_to(account.identity_subject,'UTF8')),'hex') END WHERE id=actor;
  INSERT INTO public.identity_audit_events(user_id,action) VALUES(actor,'account.deleted');
  RETURN CASE WHEN account.identity_subject IS NULL AND customer IS NULL AND cardinality(customers)=0 THEN 'deleted' ELSE 'pending' END;
END $$;

CREATE FUNCTION public.valtally_erase_access_grants() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public'
    AS $$
BEGIN
  DELETE FROM public.account_pro_grants WHERE user_id = NEW.id;
  DELETE FROM public.account_plugin_grants WHERE user_id = NEW.id;
  RETURN NEW;
END $$;

CREATE FUNCTION public.valtally_guard_deleted_account() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog', 'public'
    AS $$
BEGIN
  IF OLD.deleted_at IS NOT NULL AND NEW IS DISTINCT FROM OLD THEN
    RAISE EXCEPTION 'deleted account is immutable' USING ERRCODE='23514';
  END IF;
  IF NEW.asset_id IS DISTINCT FROM OLD.asset_id OR NEW.deleted_at IS DISTINCT FROM OLD.deleted_at THEN
    IF NOT pg_try_advisory_xact_lock(hashtextextended(OLD.financial_space_id::text,hashtextextended('valtally/opening-ledger/v1',0))) THEN
      RAISE EXCEPTION 'account correction requires ledger lock' USING ERRCODE='23514';
    END IF;
    IF public.valtally_account_usage_reason(OLD.financial_space_id,OLD.id) IS NOT NULL THEN
      RAISE EXCEPTION 'used account cannot be corrected or deleted' USING ERRCODE='23514';
    END IF;
  END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION public.valtally_guard_pat_lifecycle() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
    BEGIN
        IF OLD.revoked_at IS NOT NULL AND NEW.revoked_at IS DISTINCT FROM OLD.revoked_at THEN
            RAISE EXCEPTION 'PAT revocation is terminal' USING ERRCODE = '23514';
        END IF;
        IF OLD.last_used_at IS NOT NULL
           AND (NEW.last_used_at IS NULL OR NEW.last_used_at < OLD.last_used_at) THEN
            RAISE EXCEPTION 'PAT last-used time is monotonic' USING ERRCODE = '23514';
        END IF;
        IF NEW.updated_at < OLD.updated_at THEN
            RAISE EXCEPTION 'PAT update time is monotonic' USING ERRCODE = '23514';
        END IF;
        RETURN NEW;
    END
    $$;

CREATE FUNCTION public.valtally_guard_referenced_account_structure() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
    BEGIN
        IF (
            NEW.accounting_role,
            NEW.asset_policy,
            NEW.asset_id,
            NEW.visibility,
            NEW.account_type
        ) IS DISTINCT FROM (
            OLD.accounting_role,
            OLD.asset_policy,
            OLD.asset_id,
            OLD.visibility,
            OLD.account_type
        ) THEN
            IF NOT pg_try_advisory_xact_lock(
                hashtextextended(
                    OLD.financial_space_id::text,
                    hashtextextended('valtally/opening-ledger/v1', 0)
                )
            ) THEN
                RAISE EXCEPTION 'opening commit in progress; retry metadata update'
                    USING ERRCODE = '40001';
            END IF;
            IF EXISTS (
                SELECT 1
                  FROM public.postings posting
                 WHERE posting.financial_space_id = OLD.financial_space_id
                   AND posting.account_id = OLD.id
            ) THEN
                RAISE EXCEPTION 'referenced account accounting structure is immutable'
                    USING ERRCODE = '23514';
            END IF;
        END IF;
        RETURN NEW;
    END
    $$;

CREATE FUNCTION public.valtally_guard_referenced_asset_identity() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF (NEW.decimal_places, NEW.code, NEW.kind, NEW.network, NEW.contract_address)
    IS DISTINCT FROM (OLD.decimal_places, OLD.code, OLD.kind, OLD.network, OLD.contract_address) THEN
    IF NOT pg_try_advisory_xact_lock(hashtextextended(
      OLD.financial_space_id::text, hashtextextended('valtally/opening-ledger/v1', 0)
    )) THEN
      RAISE EXCEPTION 'financial write in progress; retry metadata update' USING ERRCODE = '40001';
    END IF;
    IF EXISTS (SELECT 1 FROM public.postings
               WHERE financial_space_id = OLD.financial_space_id AND asset_id = OLD.id)
      OR EXISTS (SELECT 1 FROM public.property_objects
                 WHERE financial_space_id = OLD.financial_space_id AND asset_id = OLD.id) THEN
      RAISE EXCEPTION 'referenced asset accounting identity is immutable' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END
$$;

CREATE FUNCTION public.valtally_guard_revision_append() RETURNS trigger
    LANGUAGE plpgsql
    SET plan_cache_mode TO 'force_custom_plan'
    AS $$
DECLARE transaction_id bigint := (pg_current_xact_id()::text::bigint % 4294967296); invalid_snapshot boolean;
BEGIN
 -- Validate each revision in the inserted snapshot set once. Existing revisions
 -- are immutable even if this transaction made deferred constraints immediate.
 -- Valid batches examine every snapshot. Aggregate the predicate so the planner
 -- costs the complete join instead of favouring a first-error nested-loop scan.
 SELECT coalesce(bool_or(
    revision.id IS NULL
    OR (TG_TABLE_NAME='postings' AND revision.state<>'posted')
    OR revision.xmin::text::bigint IS DISTINCT FROM transaction_id
   ),false) INTO invalid_snapshot
   FROM (SELECT DISTINCT financial_space_id,revision_id FROM inserted_snapshots) snapshot
   LEFT JOIN public.journal_entry_revisions revision
     ON revision.financial_space_id=snapshot.financial_space_id
    AND revision.id=snapshot.revision_id;
 IF invalid_snapshot THEN RAISE EXCEPTION 'revision snapshots cannot be extended after commit' USING ERRCODE='23514'; END IF;
 RETURN NULL;
END $$;

CREATE FUNCTION public.valtally_guard_revision_fields() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog', 'public'
    SET plan_cache_mode TO 'force_custom_plan'
    AS $$
BEGIN
  IF TG_OP = 'DELETE' AND public.valtally_space_erasure_cascade(OLD.financial_space_id) THEN RETURN OLD; END IF;
  IF TG_OP <> 'INSERT' THEN RAISE EXCEPTION 'revision fields are immutable' USING ERRCODE = '23514'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.journal_entry_revisions r WHERE r.financial_space_id=NEW.financial_space_id
    AND r.id=NEW.revision_id AND r.state='posted' AND r.xmin::text::bigint=(pg_current_xact_id()::text::bigint % 4294967296))
    THEN RAISE EXCEPTION 'fields require a new posted revision' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION public.valtally_guard_stable_entry() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog', 'public'
    AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF public.valtally_space_erasure_cascade(OLD.financial_space_id) THEN RETURN OLD; END IF;
    RAISE EXCEPTION 'journal identity is immutable' USING ERRCODE = '23514';
  END IF;
  IF ROW(NEW.id,NEW.financial_space_id,NEW.origin,NEW.entry_kind,NEW.opening_account_id,NEW.created_at)
    IS DISTINCT FROM ROW(OLD.id,OLD.financial_space_id,OLD.origin,OLD.entry_kind,OLD.opening_account_id,OLD.created_at)
    THEN RAISE EXCEPTION 'journal identity is immutable' USING ERRCODE = '23514'; END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION public.valtally_ingestion_close_actor(actor uuid, space uuid) RETURNS void
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog', 'public'
    AS $$
BEGIN
  UPDATE public.bank_provider_credentials SET secret_envelope=NULL, revoked_at=COALESCE(revoked_at, clock_timestamp())
    WHERE financial_space_id=space AND owner_user_id=actor;
  DELETE FROM public.bank_balances WHERE financial_space_id=space AND owner_user_id=actor;
  UPDATE public.bank_connections SET session_envelope=repeat('0',40), status='disconnected'
    WHERE financial_space_id=space AND owner_user_id=actor;
  UPDATE public.bank_authorizations SET url_envelope=repeat('0',40), expires_at=LEAST(expires_at,clock_timestamp())
    WHERE financial_space_id=space AND owner_user_id=actor;
  UPDATE public.bank_account_links SET next_sync_at=NULL, sync_interval_hours=NULL
    WHERE financial_space_id=space AND owner_user_id=actor;
  DELETE FROM public.crypto_prices WHERE financial_space_id=space AND owner_user_id=actor;
  DELETE FROM public.crypto_assets WHERE financial_space_id=space AND owner_user_id=actor;
  DELETE FROM public.crypto_history WHERE financial_space_id=space AND owner_user_id=actor;
  UPDATE public.crypto_connections SET secret_envelope=NULL, revoked_at=COALESCE(revoked_at,clock_timestamp()),
    snapshot=NULL, sync_state='{}', next_sync_at=NULL, lease_id=NULL, lease_until=NULL, last_error=NULL
    WHERE financial_space_id=space AND owner_user_id=actor;
END $$;

CREATE FUNCTION public.valtally_lock_live_actor(actor uuid, exclusive boolean) RETURNS boolean
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public'
    AS $$
BEGIN
  IF actor IS DISTINCT FROM public.valtally_actor_context() THEN RETURN false; END IF;
  IF exclusive THEN
    PERFORM id FROM public.users WHERE id=actor AND deleted_at IS NULL FOR UPDATE;
  ELSE
    PERFORM id FROM public.users WHERE id=actor AND deleted_at IS NULL FOR SHARE;
  END IF;
  RETURN FOUND;
END $$;

CREATE FUNCTION public.valtally_redact_deleted_crypto_connection() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog', 'public'
    AS $$
BEGIN
  IF NEW.revoked_at IS NOT NULL THEN
    NEW.name := 'Deleted connection'; NEW.chain := ''; NEW.address := NULL; NEW.exchange := NULL;
    NEW.account_identity := ''; NEW.secret_envelope := NULL; NEW.snapshot := NULL;
    NEW.synced_at := NULL; NEW.next_sync_at := NULL; NEW.sync_state := '{}'::jsonb;
    NEW.lease_id := NULL; NEW.lease_until := NULL; NEW.last_error := NULL;
  END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION public.valtally_reject_ledger_history_change() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog', 'public'
    AS $$
BEGIN
  IF TG_OP = 'DELETE' AND public.valtally_space_erasure_cascade(OLD.financial_space_id) THEN RETURN OLD; END IF;
  RAISE EXCEPTION 'posted ledger history is immutable' USING ERRCODE = '23514';
END $$;

CREATE FUNCTION public.valtally_require_active_credential_member() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public'
    AS $$
DECLARE credential_actor uuid;
BEGIN
  IF NEW.revoked_at IS NOT NULL THEN RETURN NEW; END IF;
  credential_actor := (to_jsonb(NEW)->>TG_ARGV[0])::uuid;
  PERFORM id FROM public.financial_space_members
    WHERE financial_space_id=NEW.financial_space_id AND user_id=credential_actor AND departed_at IS NULL FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Space membership is unavailable' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION public.valtally_require_available_account() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog', 'public'
    AS $$
DECLARE column_name text; account uuid; any_account boolean := false;
BEGIN
  FOREACH column_name IN ARRAY TG_ARGV LOOP
    IF to_jsonb(NEW)->>column_name IS NOT NULL THEN any_account := true; END IF;
  END LOOP;
  IF NOT any_account THEN RETURN NEW; END IF;
  IF NOT pg_try_advisory_xact_lock(hashtextextended(NEW.financial_space_id::text,hashtextextended('valtally/opening-ledger/v1',0))) THEN
    RAISE EXCEPTION 'account reference requires ledger lock' USING ERRCODE='23514';
  END IF;
  FOREACH column_name IN ARRAY TG_ARGV LOOP
    account := (to_jsonb(NEW)->>column_name)::uuid;
    IF account IS NOT NULL THEN
      PERFORM id FROM public.accounts WHERE financial_space_id=NEW.financial_space_id
        AND id=account AND deleted_at IS NULL FOR SHARE;
      IF NOT FOUND THEN RAISE EXCEPTION 'account is unavailable' USING ERRCODE='23514'; END IF;
    END IF;
  END LOOP;
  RETURN NEW;
END $$;

CREATE FUNCTION public.valtally_require_live_actor() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public'
    AS $$
BEGIN
  PERFORM id FROM public.users WHERE id = (to_jsonb(NEW)->>TG_ARGV[0])::uuid AND deleted_at IS NULL FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'actor is closed' USING ERRCODE = '23514'; END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION public.valtally_revoke_space_member(actor uuid, session uuid, space uuid, member uuid, expected_access uuid) RETURNS text
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public'
    AS $$
DECLARE membership public.financial_space_members%ROWTYPE;
BEGIN
  IF actor IS DISTINCT FROM public.valtally_actor_context() OR space IS DISTINCT FROM public.valtally_space_context()
    THEN RETURN 'authentication_required'; END IF;
  IF actor=member THEN RETURN 'validation_failed'; END IF;
  -- Account erasure takes the user lock before session/root locks. Match that order.
  PERFORM id FROM public.users WHERE id IN (actor,member) AND deleted_at IS NULL ORDER BY id FOR SHARE;
  IF NOT EXISTS (SELECT 1 FROM public.users WHERE id=actor AND deleted_at IS NULL)
    THEN RETURN 'authentication_required'; END IF;
  PERFORM id FROM public.sessions WHERE id=session AND user_id=actor AND revoked_at IS NULL
    AND absolute_expires_at>clock_timestamp() AND last_seen_at>clock_timestamp()-interval '24 hours' FOR SHARE;
  IF NOT FOUND THEN RETURN 'authentication_required'; END IF;
  -- Check authority before waiting on another member's credentials, then recheck
  -- under the root lock. Delegated operations lock PAT -> AI -> domain rows;
  -- replacement locks an existing AI row before inserting its successor.
  PERFORM m.id FROM public.financial_space_members m JOIN public.financial_spaces s ON s.id=m.financial_space_id
    WHERE m.financial_space_id=space AND m.user_id=actor AND m.role='owner' AND m.departed_at IS NULL AND s.archived_at IS NULL;
  IF NOT FOUND THEN RETURN 'not_found'; END IF;
  PERFORM id FROM public.personal_access_tokens
    WHERE financial_space_id=space AND created_by=member AND revoked_at IS NULL ORDER BY id FOR UPDATE;
  PERFORM id FROM public.ai_connections
    WHERE financial_space_id=space AND actor_id=member AND revoked_at IS NULL ORDER BY id FOR UPDATE;
  -- Non-key root/member locks retain lifecycle serialization while allowing the
  -- KEY SHARE checks of immutable financial history and audit references.
  -- Invitation acceptance, cancellation and ownership transfer share this root lock.
  PERFORM id FROM public.financial_spaces WHERE id=space AND archived_at IS NULL FOR NO KEY UPDATE;
  IF NOT FOUND THEN RETURN 'not_found'; END IF;
  PERFORM id FROM public.financial_space_members
    WHERE financial_space_id=space AND user_id=actor AND role='owner' AND departed_at IS NULL;
  IF NOT FOUND THEN RETURN 'not_found'; END IF;
  SELECT * INTO membership FROM public.financial_space_members
    WHERE financial_space_id=space AND user_id=member FOR NO KEY UPDATE;
  IF NOT FOUND OR membership.role<>'editor' THEN RETURN 'not_found'; END IF;
  IF membership.access_id IS DISTINCT FROM expected_access THEN RETURN 'precondition_failed'; END IF;
  IF membership.departed_at IS NOT NULL THEN RETURN 'revoked'; END IF;
  -- Inserts admitted before departure may have committed after the initial scan.
  -- Departure waits for their membership SHARE locks; later inserts are denied.
  UPDATE public.financial_space_members SET departed_at=clock_timestamp()
    WHERE financial_space_id=space AND user_id=member;
  -- A late credential can already be in use, with its operation waiting for our
  -- root lock (for example setAssetRate). Never wait for that credential here:
  -- NOWAIT rolls back the entire transaction, and the service retries from entry.
  PERFORM id FROM public.personal_access_tokens
    WHERE financial_space_id=space AND created_by=member AND revoked_at IS NULL ORDER BY id FOR UPDATE NOWAIT;
  PERFORM id FROM public.ai_connections
    WHERE financial_space_id=space AND actor_id=member AND revoked_at IS NULL ORDER BY id FOR UPDATE NOWAIT;
  UPDATE public.personal_access_tokens SET revoked_at=clock_timestamp()
    WHERE financial_space_id=space AND created_by=member AND revoked_at IS NULL;
  UPDATE public.ai_connections SET revoked_at=clock_timestamp()
    WHERE financial_space_id=space AND actor_id=member AND revoked_at IS NULL;
  INSERT INTO public.space_access_events(financial_space_id,actor_id,kind,target_user_id,access_id)
    VALUES(space,actor,'member_revoked',member,expected_access);
  RETURN 'revoked';
END $$;

CREATE FUNCTION public.valtally_space_context() RETURNS uuid
    LANGUAGE sql STABLE PARALLEL SAFE
    AS $$ SELECT nullif(current_setting('valtally.space_id', true), '')::uuid $$;

CREATE FUNCTION public.valtally_space_erasure_cascade(space uuid) RETURNS boolean
    LANGUAGE sql
    SET search_path TO 'pg_catalog', 'public'
    AS $$
  SELECT pg_trigger_depth() > 1 AND space = public.valtally_space_context()
    AND NOT EXISTS (SELECT 1 FROM public.financial_spaces WHERE id = space)
$$;

CREATE FUNCTION public.valtally_transfer_space_owner(actor uuid, session uuid, space uuid, successor uuid) RETURNS text
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public'
    AS $$
BEGIN
  IF actor IS DISTINCT FROM public.valtally_actor_context() OR space IS DISTINCT FROM public.valtally_space_context()
    THEN RETURN 'authentication_required'; END IF;
  IF actor=successor THEN RETURN 'validation_failed'; END IF;
  PERFORM id FROM public.users WHERE id IN (actor,successor) AND deleted_at IS NULL ORDER BY id FOR SHARE;
  IF NOT EXISTS (SELECT 1 FROM public.users WHERE id=actor AND deleted_at IS NULL)
    THEN RETURN 'authentication_required'; END IF;
  PERFORM id FROM public.sessions WHERE id=session AND user_id=actor AND revoked_at IS NULL
    AND absolute_expires_at>clock_timestamp() AND last_seen_at>clock_timestamp()-interval '24 hours' FOR SHARE;
  IF NOT FOUND THEN RETURN 'authentication_required'; END IF;
  PERFORM id FROM public.financial_spaces WHERE id=space AND archived_at IS NULL FOR NO KEY UPDATE;
  IF NOT FOUND THEN RETURN 'not_found'; END IF;
  PERFORM id FROM public.financial_space_members WHERE financial_space_id=space AND user_id=actor AND role='owner' AND departed_at IS NULL FOR NO KEY UPDATE;
  IF NOT FOUND THEN RETURN 'not_found'; END IF;
  PERFORM id FROM public.financial_space_members WHERE financial_space_id=space AND user_id=successor AND departed_at IS NULL FOR NO KEY UPDATE;
  IF NOT FOUND THEN RETURN 'not_found'; END IF;
  UPDATE public.financial_space_members SET role='owner' WHERE financial_space_id=space AND user_id=successor;
  UPDATE public.financial_space_members SET role='editor' WHERE financial_space_id=space AND user_id=actor;
  INSERT INTO public.space_ownership_events(financial_space_id,actor_id,successor_id) VALUES(space,actor,successor);
  RETURN 'transferred';
END $$;

CREATE FUNCTION public.valtally_validate_posted_revision() RETURNS trigger
    LANGUAGE plpgsql
    SET plan_cache_mode TO 'force_generic_plan'
    SET enable_seqscan TO 'off'
    AS $$
DECLARE checked_space_id uuid; checked_revision_id uuid; posting_count bigint; revision_state text; unbalanced boolean;
BEGIN
 checked_space_id:=NEW.financial_space_id;
 -- Revision state is immutable. Posting inserts are restricted below to a
 -- newly assembled posted snapshot, so commit need not re-read state for every
 -- posting (a cached tiny-table scan otherwise grows quadratically on import).
 IF TG_TABLE_NAME='journal_entry_revisions' THEN
  checked_revision_id:=NEW.id; revision_state:=NEW.state;
 ELSE checked_revision_id:=NEW.revision_id; revision_state:='posted'; END IF;
 -- One scan verifies both cardinality and exact balance for every asset.
 SELECT coalesce(sum(asset_count),0)::bigint, coalesce(bool_or(asset_sum<>0),false)
  INTO posting_count,unbalanced
  FROM (
   SELECT count(*) AS asset_count,sum(quantity) AS asset_sum
    FROM public.postings
    WHERE financial_space_id=checked_space_id AND revision_id=checked_revision_id
    GROUP BY asset_id
  ) AS balances;
 IF revision_state='deleted' THEN
  IF posting_count<>0 THEN RAISE EXCEPTION 'deleted revisions have no postings' USING ERRCODE='23514'; END IF;
 ELSIF revision_state='posted' THEN
  IF posting_count<2 THEN RAISE EXCEPTION 'a posted revision requires at least two postings' USING ERRCODE='23514'; END IF;
  IF unbalanced
  THEN RAISE EXCEPTION 'a posted revision must balance in every asset' USING ERRCODE='23514'; END IF;
 END IF;
 RETURN NULL;
END $$;

CREATE FUNCTION public.valtally_validate_posting_batch() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
 -- Each owner inserts complete revision legs together. Validate the transition set
 -- once, including late inserts after deferred constraints were made immediate.
 IF EXISTS (SELECT 1 FROM inserted_postings GROUP BY financial_space_id,revision_id,asset_id HAVING sum(quantity)<>0)
 THEN RAISE EXCEPTION 'a posting batch must balance in every revision and asset' USING ERRCODE='23514'; END IF;
 RETURN NULL;
END $$;

CREATE FUNCTION public.valtally_validate_revision_chain() RETURNS trigger
    LANGUAGE plpgsql
    SET plan_cache_mode TO 'force_generic_plan'
    SET enable_seqscan TO 'off'
    AS $$
DECLARE checked_entry uuid; checked_space uuid; current_id uuid; maximum_id uuid;
BEGIN
 checked_space:=NEW.financial_space_id;
 IF TG_TABLE_NAME='journal_entries' THEN checked_entry:=NEW.id;
 ELSE
  checked_entry:=NEW.journal_entry_id;
  -- Older edges are already validated and immutable. Validate each new edge
  -- once, including every edge when a transaction assembles several revisions.
  IF NEW.revision_number=1 AND NOT EXISTS (
   SELECT 1 FROM public.journal_entries e
    WHERE e.financial_space_id=checked_space AND e.id=checked_entry
      AND e.entry_kind=NEW.entry_kind
      AND e.opening_account_id IS NOT DISTINCT FROM NEW.opening_account_id
  ) THEN RAISE EXCEPTION 'initial revision must match stable journal identity' USING ERRCODE='23514'; END IF;
  IF NEW.revision_number>1 AND NOT EXISTS (
   SELECT 1 FROM public.journal_entry_revisions p
    WHERE p.financial_space_id=checked_space AND p.journal_entry_id=checked_entry
      AND p.id=NEW.previous_revision_id AND p.revision_number=NEW.revision_number-1
  ) THEN RAISE EXCEPTION 'journal revisions require a direct predecessor' USING ERRCODE='23514'; END IF;
 END IF;
 SELECT e.current_revision_id, (
  SELECT r.id FROM public.journal_entry_revisions r
   WHERE r.financial_space_id=checked_space AND r.journal_entry_id=checked_entry
   ORDER BY r.revision_number DESC LIMIT 1
 ) INTO current_id,maximum_id FROM public.journal_entries e
   WHERE e.financial_space_id=checked_space AND e.id=checked_entry;
 IF current_id IS NULL OR current_id IS DISTINCT FROM maximum_id
 THEN RAISE EXCEPTION 'journal pointer must identify the maximum revision' USING ERRCODE='23514'; END IF;
 RETURN NULL;
END $$;

CREATE FUNCTION public.valtally_validate_revision_items() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog', 'public'
    SET plan_cache_mode TO 'force_generic_plan'
    AS $$
DECLARE r public.journal_entry_revisions; user_asset uuid; total numeric; detailed numeric; user_count integer;
BEGIN
 SELECT * INTO STRICT r FROM public.journal_entry_revisions WHERE financial_space_id=NEW.financial_space_id AND id=NEW.revision_id;
 IF r.state<>'posted' OR r.entry_kind NOT IN ('expense','income') THEN RAISE EXCEPTION 'items require an expense or income' USING ERRCODE='23514'; END IF;
 SELECT count(*), min(p.asset_id::text)::uuid, sum(abs(p.quantity)) INTO user_count,user_asset,total
 FROM public.postings p JOIN public.accounts a ON a.financial_space_id=p.financial_space_id AND a.id=p.account_id
 WHERE p.financial_space_id=r.financial_space_id AND p.revision_id=r.id AND a.visibility='user';
 IF user_count<>1 THEN RAISE EXCEPTION 'items require one account' USING ERRCODE='23514'; END IF;
 SELECT sum(amount_atoms) INTO detailed FROM public.journal_revision_items WHERE financial_space_id=r.financial_space_id AND revision_id=r.id;
 IF detailed>total OR EXISTS(SELECT 1 FROM public.journal_revision_items i LEFT JOIN public.categories c ON c.financial_space_id=i.financial_space_id AND c.id=i.category_id
 WHERE i.financial_space_id=r.financial_space_id AND i.revision_id=r.id AND (i.asset_id<>user_asset OR (i.category_id IS NOT NULL AND c.direction<>r.entry_kind)))
 THEN RAISE EXCEPTION 'invalid item allocation' USING ERRCODE='23514'; END IF;
 IF EXISTS (
  WITH expected AS (
   SELECT category_id,sum(atoms) AS atoms FROM (
    SELECT coalesce(category_id,r.transaction_category_id) AS category_id,amount_atoms AS atoms FROM public.journal_revision_items WHERE financial_space_id=r.financial_space_id AND revision_id=r.id
    UNION ALL SELECT r.transaction_category_id,total-detailed
   ) parts GROUP BY category_id HAVING sum(atoms)<>0
  ), actual AS (
   SELECT b.category_id,sum(CASE WHEN r.entry_kind='expense' THEN p.quantity ELSE -p.quantity END) AS atoms
   FROM public.postings p JOIN public.category_backing_accounts b ON b.financial_space_id=p.financial_space_id AND b.account_id=p.account_id
   WHERE p.financial_space_id=r.financial_space_id AND p.revision_id=r.id GROUP BY b.category_id
  ) SELECT 1 FROM expected e FULL JOIN actual a USING(category_id) WHERE e.atoms IS DISTINCT FROM a.atoms
 ) THEN RAISE EXCEPTION 'item postings must match categories' USING ERRCODE='23514'; END IF;
 RETURN NULL;
END $$;

CREATE FUNCTION public.valtally_validate_transfer_fee() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog', 'public'
    SET plan_cache_mode TO 'force_generic_plan'
    AS $$
DECLARE r public.journal_entry_revisions; matched integer; total integer; expected integer;
BEGIN
  r := NEW;
  IF r.fee_quantity IS NULL OR r.state = 'deleted' THEN RETURN NULL; END IF;
  IF r.execution_source_asset_id IS NULL THEN
    expected := 4;
    SELECT count(*), count(*) FILTER (WHERE CASE p.posting_index
      WHEN 0 THEN p.account_id = r.transfer_source_account_id AND p.asset_id = r.fee_asset_id AND p.quantity < 0
      WHEN 1 THEN p.account_id = r.transfer_destination_account_id AND p.asset_id = r.fee_asset_id AND p.quantity > 0
      WHEN 2 THEN p.account_id = r.transfer_source_account_id AND p.asset_id = r.fee_asset_id AND p.quantity = -r.fee_quantity
      WHEN 3 THEN p.asset_id = r.fee_asset_id AND p.quantity = r.fee_quantity AND EXISTS (
        SELECT 1 FROM public.category_backing_accounts b WHERE b.financial_space_id = r.financial_space_id
          AND b.account_id = p.account_id AND b.asset_id = r.fee_asset_id
          AND b.category_id = r.fee_category_id AND b.category_direction = 'expense')
      ELSE false END)
    INTO total, matched FROM public.postings p
    WHERE p.financial_space_id = r.financial_space_id AND p.revision_id = r.id;
  ELSE
    expected := 6;
    SELECT count(*), count(*) FILTER (WHERE CASE p.posting_index
      WHEN 0 THEN p.account_id = r.transfer_source_account_id AND p.asset_id = r.execution_source_asset_id AND p.quantity = -r.execution_source_quantity
      WHEN 1 THEN a.system_purpose = 'trading' AND p.asset_id = r.execution_source_asset_id AND p.quantity = r.execution_source_quantity
      WHEN 2 THEN a.system_purpose = 'trading' AND p.asset_id = r.execution_destination_asset_id AND p.quantity = -r.execution_destination_quantity
      WHEN 3 THEN p.account_id = r.transfer_destination_account_id AND p.asset_id = r.execution_destination_asset_id AND p.quantity = r.execution_destination_quantity
      WHEN 4 THEN p.account_id = r.transfer_source_account_id AND p.asset_id = r.fee_asset_id AND p.quantity = -r.fee_quantity
      WHEN 5 THEN p.asset_id = r.fee_asset_id AND p.quantity = r.fee_quantity AND EXISTS (
        SELECT 1 FROM public.category_backing_accounts b WHERE b.financial_space_id = r.financial_space_id
          AND b.account_id = p.account_id AND b.asset_id = r.fee_asset_id
          AND b.category_id = r.fee_category_id AND b.category_direction = 'expense')
      ELSE false END)
    INTO total, matched FROM public.postings p JOIN public.accounts a
      ON a.financial_space_id = p.financial_space_id AND a.id = p.account_id
    WHERE p.financial_space_id = r.financial_space_id AND p.revision_id = r.id;
  END IF;
  IF total <> expected OR matched <> expected THEN
    RAISE EXCEPTION 'fee postings must match revision metadata' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END $$;

-- Primary keys and unique constraints

ALTER TABLE ONLY public.account_billing
    ADD CONSTRAINT account_billing_customer_id_key UNIQUE (customer_id);

ALTER TABLE ONLY public.account_billing_events
    ADD CONSTRAINT account_billing_events_pkey PRIMARY KEY (user_id, event_id);

ALTER TABLE ONLY public.account_billing_mappings
    ADD CONSTRAINT account_billing_mappings_pkey PRIMARY KEY (user_id, kind);

ALTER TABLE ONLY public.account_billing
    ADD CONSTRAINT account_billing_pkey PRIMARY KEY (user_id);

ALTER TABLE ONLY public.account_deletion_jobs
    ADD CONSTRAINT account_deletion_jobs_pkey PRIMARY KEY (user_id);

ALTER TABLE ONLY public.account_owners
    ADD CONSTRAINT account_owners_financial_space_id_account_id_person_id_key UNIQUE (financial_space_id, account_id, person_id);

ALTER TABLE ONLY public.account_owners
    ADD CONSTRAINT account_owners_financial_space_id_id_key UNIQUE (financial_space_id, id);

ALTER TABLE ONLY public.account_owners
    ADD CONSTRAINT account_owners_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.account_plugin_grants
    ADD CONSTRAINT account_plugin_grants_pkey PRIMARY KEY (user_id, plugin_id);

ALTER TABLE ONLY public.account_pro_grants
    ADD CONSTRAINT account_pro_grants_pkey PRIMARY KEY (user_id);

ALTER TABLE ONLY public.accounts
    ADD CONSTRAINT accounts_one_opening_equity_per_asset_key UNIQUE (financial_space_id, opening_equity_asset_id);

ALTER TABLE ONLY public.accounts
    ADD CONSTRAINT accounts_one_trading_per_asset_key UNIQUE (financial_space_id, trading_asset_id);

ALTER TABLE ONLY public.accounts
    ADD CONSTRAINT accounts_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.accounts
    ADD CONSTRAINT accounts_space_backing_identity_key UNIQUE (financial_space_id, id, asset_id, accounting_role, visibility);

ALTER TABLE ONLY public.accounts
    ADD CONSTRAINT accounts_space_id_asset_key UNIQUE (financial_space_id, id, asset_id);

ALTER TABLE ONLY public.accounts
    ADD CONSTRAINT accounts_space_id_visibility_key UNIQUE (financial_space_id, id, visibility);

ALTER TABLE ONLY public.accounts
    ADD CONSTRAINT accounts_space_ownership_key UNIQUE (financial_space_id, id);

ALTER TABLE ONLY public.accounts
    ADD CONSTRAINT accounts_space_trading_identity_key UNIQUE (financial_space_id, id, asset_id, visibility, system_purpose);

ALTER TABLE ONLY public.ai_connection_events
    ADD CONSTRAINT ai_connection_events_financial_space_id_id_key UNIQUE (financial_space_id, id);

ALTER TABLE ONLY public.ai_connection_events
    ADD CONSTRAINT ai_connection_events_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.ai_connections
    ADD CONSTRAINT ai_connections_financial_space_id_id_key UNIQUE (financial_space_id, id);

ALTER TABLE ONLY public.ai_connections
    ADD CONSTRAINT ai_connections_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.assets
    ADD CONSTRAINT assets_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.assets
    ADD CONSTRAINT assets_space_code_key UNIQUE (financial_space_id, code);

ALTER TABLE ONLY public.assets
    ADD CONSTRAINT assets_space_kind_key UNIQUE (financial_space_id, id, kind);

ALTER TABLE ONLY public.assets
    ADD CONSTRAINT assets_space_ownership_key UNIQUE (financial_space_id, id);

ALTER TABLE ONLY public.audit_events
    ADD CONSTRAINT audit_events_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.audit_events
    ADD CONSTRAINT audit_events_space_ownership_key UNIQUE (financial_space_id, id);

ALTER TABLE ONLY public.bank_account_links
    ADD CONSTRAINT bank_account_links_financial_space_id_connection_id_source__key UNIQUE (financial_space_id, connection_id, source_id);

ALTER TABLE ONLY public.bank_account_links
    ADD CONSTRAINT bank_account_links_financial_space_id_id_key UNIQUE (financial_space_id, id);

ALTER TABLE ONLY public.bank_account_links
    ADD CONSTRAINT bank_account_links_owner_key UNIQUE (financial_space_id, owner_user_id, id);

ALTER TABLE ONLY public.bank_account_links
    ADD CONSTRAINT bank_account_links_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.bank_authorizations
    ADD CONSTRAINT bank_authorizations_financial_space_id_id_key UNIQUE (financial_space_id, id);

ALTER TABLE ONLY public.bank_authorizations
    ADD CONSTRAINT bank_authorizations_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.bank_balances
    ADD CONSTRAINT bank_balances_financial_space_id_id_key UNIQUE (financial_space_id, id);

ALTER TABLE ONLY public.bank_balances
    ADD CONSTRAINT bank_balances_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.bank_connections
    ADD CONSTRAINT bank_connections_financial_space_id_id_key UNIQUE (financial_space_id, id);

ALTER TABLE ONLY public.bank_connections
    ADD CONSTRAINT bank_connections_financial_space_id_owner_user_id_id_key UNIQUE (financial_space_id, owner_user_id, id);

ALTER TABLE ONLY public.bank_connections
    ADD CONSTRAINT bank_connections_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.bank_history_links
    ADD CONSTRAINT bank_history_links_pkey PRIMARY KEY (financial_space_id, owner_user_id, source_identity);

ALTER TABLE ONLY public.bank_history_rows
    ADD CONSTRAINT bank_history_rows_financial_space_id_owner_user_id_id_key UNIQUE (financial_space_id, owner_user_id, id);

ALTER TABLE ONLY public.bank_history_rows
    ADD CONSTRAINT bank_history_rows_financial_space_id_run_id_ordinal_key UNIQUE (financial_space_id, run_id, ordinal);

ALTER TABLE ONLY public.bank_history_rows
    ADD CONSTRAINT bank_history_rows_financial_space_id_run_id_source_identity_key UNIQUE (financial_space_id, run_id, source_identity);

ALTER TABLE ONLY public.bank_history_rows
    ADD CONSTRAINT bank_history_rows_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.bank_history_runs
    ADD CONSTRAINT bank_history_runs_financial_space_id_id_key UNIQUE (financial_space_id, id);

ALTER TABLE ONLY public.bank_history_runs
    ADD CONSTRAINT bank_history_runs_financial_space_id_owner_user_id_id_key UNIQUE (financial_space_id, owner_user_id, id);

ALTER TABLE ONLY public.bank_history_runs
    ADD CONSTRAINT bank_history_runs_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.bank_import_identity_keys
    ADD CONSTRAINT bank_import_identity_keys_pkey PRIMARY KEY (financial_space_id, owner_user_id, provider, application_id, identification_hash);

ALTER TABLE ONLY public.bank_provider_credentials
    ADD CONSTRAINT bank_provider_credentials_financial_space_id_id_key UNIQUE (financial_space_id, id);

ALTER TABLE ONLY public.bank_provider_credentials
    ADD CONSTRAINT bank_provider_credentials_financial_space_id_owner_user_id__key UNIQUE (financial_space_id, owner_user_id, id);

ALTER TABLE ONLY public.bank_provider_credentials
    ADD CONSTRAINT bank_provider_credentials_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.budget_allocations
    ADD CONSTRAINT budget_allocations_pkey PRIMARY KEY (financial_space_id, id);

ALTER TABLE ONLY public.budget_members
    ADD CONSTRAINT budget_members_financial_space_id_id_key UNIQUE (financial_space_id, id);

ALTER TABLE ONLY public.budget_members
    ADD CONSTRAINT budget_members_pkey PRIMARY KEY (financial_space_id, budget_id, category_id);

ALTER TABLE ONLY public.categories
    ADD CONSTRAINT categories_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.categories
    ADD CONSTRAINT categories_space_direction_key UNIQUE (financial_space_id, id, direction);

ALTER TABLE ONLY public.categories
    ADD CONSTRAINT categories_space_ownership_key UNIQUE (financial_space_id, id);

ALTER TABLE ONLY public.categories
    ADD CONSTRAINT categories_space_template_code_key UNIQUE (financial_space_id, template_code);

ALTER TABLE ONLY public.category_backing_accounts
    ADD CONSTRAINT category_backing_accounts_account_key UNIQUE (financial_space_id, account_id);

ALTER TABLE ONLY public.category_backing_accounts
    ADD CONSTRAINT category_backing_accounts_category_asset_key UNIQUE (financial_space_id, category_id, asset_id);

ALTER TABLE ONLY public.category_backing_accounts
    ADD CONSTRAINT category_backing_accounts_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.category_backing_accounts
    ADD CONSTRAINT category_backing_accounts_space_ownership_key UNIQUE (financial_space_id, id);

ALTER TABLE ONLY public.crypto_account_bindings
    ADD CONSTRAINT crypto_account_bindings_pkey PRIMARY KEY (financial_space_id, owner_user_id, connection_id, source_asset_id);

ALTER TABLE ONLY public.crypto_assets
    ADD CONSTRAINT crypto_assets_pkey PRIMARY KEY (financial_space_id, connection_id, asset_id);

ALTER TABLE ONLY public.crypto_connections
    ADD CONSTRAINT crypto_connections_financial_space_id_owner_user_id_id_key UNIQUE (financial_space_id, owner_user_id, id);

ALTER TABLE ONLY public.crypto_connections
    ADD CONSTRAINT crypto_connections_pkey PRIMARY KEY (financial_space_id, id);

ALTER TABLE ONLY public.crypto_history
    ADD CONSTRAINT crypto_history_pkey PRIMARY KEY (financial_space_id, connection_id, transaction_id, revision);

ALTER TABLE ONLY public.crypto_prices
    ADD CONSTRAINT crypto_prices_pkey PRIMARY KEY (financial_space_id, connection_id, asset_id, observed_at, provider);

ALTER TABLE ONLY public.crypto_review_decisions
    ADD CONSTRAINT crypto_review_decisions_pkey PRIMARY KEY (financial_space_id, owner_user_id, source_identity);

ALTER TABLE ONLY public.crypto_review_entries
    ADD CONSTRAINT crypto_review_entries_pkey PRIMARY KEY (financial_space_id, owner_user_id, source_identity, component_id);

ALTER TABLE ONLY public.crypto_sender_lookups
    ADD CONSTRAINT crypto_sender_lookups_pkey PRIMARY KEY (financial_space_id, connection_id, transaction_id, revision);

ALTER TABLE ONLY public.crypto_source_aliases
    ADD CONSTRAINT crypto_source_aliases_pkey PRIMARY KEY (financial_space_id, owner_user_id, key_identity);

ALTER TABLE ONLY public.csv_import_identity_keys
    ADD CONSTRAINT csv_import_identity_keys_pkey PRIMARY KEY (financial_space_id, adapter_version);

ALTER TABLE ONLY public.debts
    ADD CONSTRAINT debts_financial_space_id_account_id_key UNIQUE (financial_space_id, account_id);

ALTER TABLE ONLY public.debts
    ADD CONSTRAINT debts_pkey PRIMARY KEY (financial_space_id, id);

ALTER TABLE ONLY public.financial_services
    ADD CONSTRAINT financial_services_financial_space_id_id_key UNIQUE (financial_space_id, id);

ALTER TABLE ONLY public.financial_services
    ADD CONSTRAINT financial_services_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.financial_space_members
    ADD CONSTRAINT financial_space_members_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.financial_space_members
    ADD CONSTRAINT financial_space_members_space_ownership_key UNIQUE (financial_space_id, id);

ALTER TABLE ONLY public.financial_space_members
    ADD CONSTRAINT financial_space_members_space_user_key UNIQUE (financial_space_id, user_id);

ALTER TABLE ONLY public.financial_spaces
    ADD CONSTRAINT financial_spaces_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.household_people
    ADD CONSTRAINT household_people_financial_space_id_id_key UNIQUE (financial_space_id, id);

ALTER TABLE ONLY public.household_people
    ADD CONSTRAINT household_people_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.identity_audit_events
    ADD CONSTRAINT identity_audit_events_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.identity_logout_events
    ADD CONSTRAINT identity_logout_events_pkey PRIMARY KEY (issuer, event_hash);

ALTER TABLE ONLY public.import_candidates
    ADD CONSTRAINT import_candidates_financial_space_id_draft_id_ordinal_key UNIQUE (financial_space_id, draft_id, ordinal);

ALTER TABLE ONLY public.import_candidates
    ADD CONSTRAINT import_candidates_financial_space_id_id_key UNIQUE (financial_space_id, id);

ALTER TABLE ONLY public.import_candidates
    ADD CONSTRAINT import_candidates_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.import_draft_commands
    ADD CONSTRAINT import_draft_commands_financial_space_id_actor_id_key_hash_key UNIQUE (financial_space_id, actor_id, key_hash);

ALTER TABLE ONLY public.import_draft_commands
    ADD CONSTRAINT import_draft_commands_financial_space_id_id_key UNIQUE (financial_space_id, id);

ALTER TABLE ONLY public.import_draft_commands
    ADD CONSTRAINT import_draft_commands_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.import_drafts
    ADD CONSTRAINT import_drafts_financial_space_id_id_key UNIQUE (financial_space_id, id);

ALTER TABLE ONLY public.import_drafts
    ADD CONSTRAINT import_drafts_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.import_proposals
    ADD CONSTRAINT import_proposals_financial_space_id_draft_id_ordinal_key UNIQUE (financial_space_id, draft_id, ordinal);

ALTER TABLE ONLY public.import_proposals
    ADD CONSTRAINT import_proposals_financial_space_id_id_key UNIQUE (financial_space_id, id);

ALTER TABLE ONLY public.import_proposals
    ADD CONSTRAINT import_proposals_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.import_resource_mappings
    ADD CONSTRAINT import_resource_mappings_financial_space_id_id_key UNIQUE (financial_space_id, id);

ALTER TABLE ONLY public.import_resource_mappings
    ADD CONSTRAINT import_resource_mappings_financial_space_id_source_identity_key UNIQUE (financial_space_id, source_identity);

ALTER TABLE ONLY public.import_resource_mappings
    ADD CONSTRAINT import_resource_mappings_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.import_results
    ADD CONSTRAINT import_results_financial_space_id_adapter_version_source_se_key UNIQUE (financial_space_id, adapter_version, source_set_identity);

ALTER TABLE ONLY public.import_results
    ADD CONSTRAINT import_results_financial_space_id_id_key UNIQUE (financial_space_id, id);

ALTER TABLE ONLY public.import_results
    ADD CONSTRAINT import_results_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.import_sessions
    ADD CONSTRAINT import_sessions_financial_space_id_actor_id_key_hash_key UNIQUE (financial_space_id, actor_id, key_hash);

ALTER TABLE ONLY public.import_sessions
    ADD CONSTRAINT import_sessions_financial_space_id_id_key UNIQUE (financial_space_id, id);

ALTER TABLE ONLY public.import_sessions
    ADD CONSTRAINT import_sessions_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.import_source_links
    ADD CONSTRAINT import_source_links_financial_space_id_id_key UNIQUE (financial_space_id, id);

ALTER TABLE ONLY public.import_source_links
    ADD CONSTRAINT import_source_links_financial_space_id_source_identity_key UNIQUE (financial_space_id, source_identity);

ALTER TABLE ONLY public.import_source_links
    ADD CONSTRAINT import_source_links_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.journal_entries
    ADD CONSTRAINT journal_entries_one_opening_per_account_key UNIQUE (financial_space_id, opening_account_id);

ALTER TABLE ONLY public.journal_entries
    ADD CONSTRAINT journal_entries_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.journal_entries
    ADD CONSTRAINT journal_entries_space_ownership_key UNIQUE (financial_space_id, id);

ALTER TABLE ONLY public.journal_entry_revisions
    ADD CONSTRAINT journal_entry_revisions_entry_pointer_key UNIQUE (financial_space_id, journal_entry_id, id);

ALTER TABLE ONLY public.journal_entry_revisions
    ADD CONSTRAINT journal_entry_revisions_entry_revision_key UNIQUE (financial_space_id, journal_entry_id, revision_number);

ALTER TABLE ONLY public.journal_entry_revisions
    ADD CONSTRAINT journal_entry_revisions_ledger_version_key UNIQUE (financial_space_id, ledger_version);

ALTER TABLE ONLY public.journal_entry_revisions
    ADD CONSTRAINT journal_entry_revisions_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.journal_entry_revisions
    ADD CONSTRAINT journal_entry_revisions_space_ownership_key UNIQUE (financial_space_id, id);

ALTER TABLE ONLY public.journal_revision_fields
    ADD CONSTRAINT journal_revision_fields_financial_space_id_id_key UNIQUE (financial_space_id, id);

ALTER TABLE ONLY public.journal_revision_fields
    ADD CONSTRAINT journal_revision_fields_financial_space_id_revision_id_fiel_key UNIQUE (financial_space_id, revision_id, field_id);

ALTER TABLE ONLY public.journal_revision_fields
    ADD CONSTRAINT journal_revision_fields_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.journal_revision_items
    ADD CONSTRAINT journal_revision_items_financial_space_id_id_key UNIQUE (financial_space_id, id);

ALTER TABLE ONLY public.journal_revision_items
    ADD CONSTRAINT journal_revision_items_financial_space_id_revision_id_item__key UNIQUE (financial_space_id, revision_id, item_index);

ALTER TABLE ONLY public.journal_revision_items
    ADD CONSTRAINT journal_revision_items_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.journal_entry_revisions
    ADD CONSTRAINT journal_revision_predecessor_key UNIQUE (financial_space_id, journal_entry_id, previous_revision_id);

ALTER TABLE ONLY public.journal_revision_tags
    ADD CONSTRAINT journal_revision_tags_financial_space_id_id_key UNIQUE (financial_space_id, id);

ALTER TABLE ONLY public.journal_revision_tags
    ADD CONSTRAINT journal_revision_tags_financial_space_id_revision_id_tag_id_key UNIQUE (financial_space_id, revision_id, tag_id);

ALTER TABLE ONLY public.journal_revision_tags
    ADD CONSTRAINT journal_revision_tags_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.ledger_account_day_totals
    ADD CONSTRAINT ledger_account_day_totals_financial_space_id_id_key UNIQUE (financial_space_id, id);

ALTER TABLE ONLY public.ledger_account_day_totals
    ADD CONSTRAINT ledger_account_day_totals_pkey PRIMARY KEY (financial_space_id, account_id, asset_id, effective_date);

ALTER TABLE ONLY public.ledger_flow_day_totals
    ADD CONSTRAINT ledger_flow_day_totals_financial_space_id_account_id_asset__key UNIQUE NULLS NOT DISTINCT (financial_space_id, account_id, asset_id, effective_date, category_id, flow_kind);

ALTER TABLE ONLY public.ledger_flow_day_totals
    ADD CONSTRAINT ledger_flow_day_totals_pkey PRIMARY KEY (financial_space_id, id);

ALTER TABLE ONLY public.ledger_read_state
    ADD CONSTRAINT ledger_read_state_financial_space_id_id_key UNIQUE (financial_space_id, id);

ALTER TABLE ONLY public.ledger_read_state
    ADD CONSTRAINT ledger_read_state_pkey PRIMARY KEY (financial_space_id);

ALTER TABLE ONLY public.ledger_versions
    ADD CONSTRAINT ledger_versions_one_per_space_key UNIQUE (financial_space_id);

ALTER TABLE ONLY public.ledger_versions
    ADD CONSTRAINT ledger_versions_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.ledger_versions
    ADD CONSTRAINT ledger_versions_space_ownership_key UNIQUE (financial_space_id, id);

ALTER TABLE ONLY public.login_throttle
    ADD CONSTRAINT login_throttle_pkey PRIMARY KEY (scope, subject_hash);

ALTER TABLE ONLY public.market_instruments
    ADD CONSTRAINT market_instruments_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.market_observations
    ADD CONSTRAINT market_observations_pkey PRIMARY KEY (instrument_id, series, day);

ALTER TABLE ONLY public.market_refresh_jobs
    ADD CONSTRAINT market_refresh_jobs_pkey PRIMARY KEY (instrument_id, series);

ALTER TABLE ONLY public.mcp_api_previews
    ADD CONSTRAINT mcp_api_previews_financial_space_id_id_key UNIQUE (financial_space_id, id);

ALTER TABLE ONLY public.mcp_api_previews
    ADD CONSTRAINT mcp_api_previews_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.mcp_oauth_clients
    ADD CONSTRAINT mcp_oauth_clients_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.mcp_oauth_codes
    ADD CONSTRAINT mcp_oauth_codes_code_hash_key UNIQUE (code_hash);

ALTER TABLE ONLY public.mcp_oauth_codes
    ADD CONSTRAINT mcp_oauth_codes_financial_space_id_id_key UNIQUE (financial_space_id, id);

ALTER TABLE ONLY public.mcp_oauth_codes
    ADD CONSTRAINT mcp_oauth_codes_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.mcp_oauth_tokens
    ADD CONSTRAINT mcp_oauth_tokens_financial_space_id_id_key UNIQUE (financial_space_id, id);

ALTER TABLE ONLY public.mcp_oauth_tokens
    ADD CONSTRAINT mcp_oauth_tokens_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.mcp_transaction_previews
    ADD CONSTRAINT mcp_transaction_previews_financial_space_id_connection_id_c_key UNIQUE (financial_space_id, connection_id, command_id);

ALTER TABLE ONLY public.mcp_transaction_previews
    ADD CONSTRAINT mcp_transaction_previews_financial_space_id_id_key UNIQUE (financial_space_id, id);

ALTER TABLE ONLY public.mcp_transaction_previews
    ADD CONSTRAINT mcp_transaction_previews_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.mutation_results
    ADD CONSTRAINT mutation_results_command_key UNIQUE (financial_space_id, actor_id, operation_id, idempotency_key_hash);

ALTER TABLE ONLY public.mutation_results
    ADD CONSTRAINT mutation_results_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.mutation_results
    ADD CONSTRAINT mutation_results_space_ownership_key UNIQUE (financial_space_id, id);

ALTER TABLE ONLY public.operation_quota_policy
    ADD CONSTRAINT operation_quota_policy_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.operator_access_audit
    ADD CONSTRAINT operator_access_audit_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.operator_read_audit
    ADD CONSTRAINT operator_read_audit_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.operator_statistics
    ADD CONSTRAINT operator_statistics_pkey PRIMARY KEY (identity_issuer);

ALTER TABLE ONLY public.outbox_events
    ADD CONSTRAINT outbox_events_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.outbox_events
    ADD CONSTRAINT outbox_events_space_ownership_key UNIQUE (financial_space_id, id);

ALTER TABLE ONLY public.outbox_events
    ADD CONSTRAINT outbox_events_space_sequence_key UNIQUE (financial_space_id, sequence);

ALTER TABLE ONLY public.personal_access_tokens
    ADD CONSTRAINT pat_mcp_actor UNIQUE (financial_space_id, created_by, id);

ALTER TABLE ONLY public.payer_billing_history
    ADD CONSTRAINT payer_billing_history_pkey PRIMARY KEY (user_id, space_reference);

ALTER TABLE ONLY public.payment_occurrences
    ADD CONSTRAINT payment_occurrences_financial_space_id_id_key UNIQUE (financial_space_id, id);

ALTER TABLE ONLY public.payment_occurrences
    ADD CONSTRAINT payment_occurrences_pkey PRIMARY KEY (financial_space_id, schedule_id, effective_date);

ALTER TABLE ONLY public.payment_schedules
    ADD CONSTRAINT payment_schedules_pkey PRIMARY KEY (financial_space_id, id);

ALTER TABLE ONLY public.personal_access_tokens
    ADD CONSTRAINT personal_access_tokens_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.personal_access_tokens
    ADD CONSTRAINT personal_access_tokens_space_ownership_key UNIQUE (financial_space_id, id);

ALTER TABLE ONLY public.personal_access_tokens
    ADD CONSTRAINT personal_access_tokens_space_prefix_key UNIQUE (financial_space_id, public_prefix);

ALTER TABLE ONLY public.plugin_access_policies
    ADD CONSTRAINT plugin_access_policies_pkey PRIMARY KEY (plugin_id);

ALTER TABLE ONLY public.postings
    ADD CONSTRAINT postings_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.postings
    ADD CONSTRAINT postings_revision_index_key UNIQUE (financial_space_id, revision_id, posting_index);

ALTER TABLE ONLY public.postings
    ADD CONSTRAINT postings_space_ownership_key UNIQUE (financial_space_id, id);

ALTER TABLE ONLY public.price_observations
    ADD CONSTRAINT price_observations_financial_space_id_rate_version_key UNIQUE (financial_space_id, rate_version);

ALTER TABLE ONLY public.price_observations
    ADD CONSTRAINT price_observations_pkey PRIMARY KEY (financial_space_id, id);

ALTER TABLE ONLY public.property_objects
    ADD CONSTRAINT property_objects_pkey PRIMARY KEY (financial_space_id, id);

ALTER TABLE ONLY public.property_owners
    ADD CONSTRAINT property_owners_financial_space_id_id_key UNIQUE (financial_space_id, id);

ALTER TABLE ONLY public.property_owners
    ADD CONSTRAINT property_owners_pkey PRIMARY KEY (financial_space_id, object_id, person_id);

ALTER TABLE ONLY public.property_valuations
    ADD CONSTRAINT property_valuations_financial_space_id_id_key UNIQUE (financial_space_id, id);

ALTER TABLE ONLY public.property_valuations
    ADD CONSTRAINT property_valuations_pkey PRIMARY KEY (financial_space_id, object_id, effective_date);

ALTER TABLE ONLY public.rate_versions
    ADD CONSTRAINT rate_versions_financial_space_id_id_key UNIQUE (financial_space_id, id);

ALTER TABLE ONLY public.rate_versions
    ADD CONSTRAINT rate_versions_financial_space_id_key UNIQUE (financial_space_id);

ALTER TABLE ONLY public.rate_versions
    ADD CONSTRAINT rate_versions_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.retail_receipt_links
    ADD CONSTRAINT retail_receipt_links_financial_space_id_journal_entry_id_key UNIQUE (financial_space_id, journal_entry_id);

ALTER TABLE ONLY public.retail_receipt_links
    ADD CONSTRAINT retail_receipt_links_pkey PRIMARY KEY (financial_space_id, source, source_id);

ALTER TABLE ONLY public.schema_migrations
    ADD CONSTRAINT schema_migrations_pkey PRIMARY KEY (version);

ALTER TABLE ONLY public.server_integration_events
    ADD CONSTRAINT server_integration_events_integration_id_version_key UNIQUE (integration_id, version);

ALTER TABLE ONLY public.server_integration_events
    ADD CONSTRAINT server_integration_events_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.server_integrations
    ADD CONSTRAINT server_integrations_pkey PRIMARY KEY (integration_id);

ALTER TABLE ONLY public.service_providers
    ADD CONSTRAINT service_providers_financial_space_id_id_key UNIQUE (financial_space_id, id);

ALTER TABLE ONLY public.service_providers
    ADD CONSTRAINT service_providers_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.sessions
    ADD CONSTRAINT sessions_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.sessions
    ADD CONSTRAINT sessions_token_hash_key UNIQUE (token_hash);

ALTER TABLE ONLY public.setup_secrets
    ADD CONSTRAINT setup_secrets_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.space_access_events
    ADD CONSTRAINT space_access_events_pkey PRIMARY KEY (financial_space_id, id);

ALTER TABLE ONLY public.space_billing_events
    ADD CONSTRAINT space_billing_events_financial_space_id_id_key UNIQUE (financial_space_id, id);

ALTER TABLE ONLY public.space_billing_events
    ADD CONSTRAINT space_billing_events_pkey PRIMARY KEY (financial_space_id, event_id);

ALTER TABLE ONLY public.space_billing
    ADD CONSTRAINT space_billing_financial_space_id_id_key UNIQUE (financial_space_id, id);

ALTER TABLE ONLY public.space_billing
    ADD CONSTRAINT space_billing_pkey PRIMARY KEY (financial_space_id);

ALTER TABLE ONLY public.space_event_sequences
    ADD CONSTRAINT space_event_sequences_financial_space_id_key UNIQUE (financial_space_id);

ALTER TABLE ONLY public.space_event_sequences
    ADD CONSTRAINT space_event_sequences_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.space_event_sequences
    ADD CONSTRAINT space_event_sequences_space_ownership_key UNIQUE (financial_space_id, id);

ALTER TABLE ONLY public.space_invitations
    ADD CONSTRAINT space_invitations_pkey PRIMARY KEY (financial_space_id, id);

ALTER TABLE ONLY public.space_ownership_events
    ADD CONSTRAINT space_ownership_events_pkey PRIMARY KEY (financial_space_id, id);

ALTER TABLE ONLY public.space_plan_events
    ADD CONSTRAINT space_plan_events_pkey PRIMARY KEY (financial_space_id, id);

ALTER TABLE ONLY public.space_plans
    ADD CONSTRAINT space_plans_financial_space_id_id_key UNIQUE (financial_space_id, id);

ALTER TABLE ONLY public.space_plans
    ADD CONSTRAINT space_plans_pkey PRIMARY KEY (financial_space_id);

ALTER TABLE ONLY public.tags
    ADD CONSTRAINT tags_financial_space_id_id_key UNIQUE (financial_space_id, id);

ALTER TABLE ONLY public.tags
    ADD CONSTRAINT tags_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.trading_accounts
    ADD CONSTRAINT trading_accounts_account_key UNIQUE (financial_space_id, account_id);

ALTER TABLE ONLY public.trading_accounts
    ADD CONSTRAINT trading_accounts_asset_key UNIQUE (financial_space_id, asset_id);

ALTER TABLE ONLY public.trading_accounts
    ADD CONSTRAINT trading_accounts_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.trading_accounts
    ADD CONSTRAINT trading_accounts_space_ownership_key UNIQUE (financial_space_id, id);

ALTER TABLE ONLY public.transaction_field_options
    ADD CONSTRAINT transaction_field_options_financial_space_id_field_id_id_key UNIQUE (financial_space_id, field_id, id);

ALTER TABLE ONLY public.transaction_field_options
    ADD CONSTRAINT transaction_field_options_financial_space_id_id_key UNIQUE (financial_space_id, id);

ALTER TABLE ONLY public.transaction_field_options
    ADD CONSTRAINT transaction_field_options_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.transaction_fields
    ADD CONSTRAINT transaction_fields_financial_space_id_id_key UNIQUE (financial_space_id, id);

ALTER TABLE ONLY public.transaction_fields
    ADD CONSTRAINT transaction_fields_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.user_plugin_events
    ADD CONSTRAINT user_plugin_events_pkey PRIMARY KEY (user_id, plugin_id, version);

ALTER TABLE ONLY public.user_plugins
    ADD CONSTRAINT user_plugins_pkey PRIMARY KEY (user_id, plugin_id);

ALTER TABLE ONLY public.user_preferences
    ADD CONSTRAINT user_preferences_pkey PRIMARY KEY (user_id);

ALTER TABLE ONLY public.users
    ADD CONSTRAINT users_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.wallet_owners
    ADD CONSTRAINT wallet_owners_financial_space_id_id_key UNIQUE (financial_space_id, id);

ALTER TABLE ONLY public.wallet_owners
    ADD CONSTRAINT wallet_owners_financial_space_id_wallet_id_person_id_key UNIQUE (financial_space_id, wallet_id, person_id);

ALTER TABLE ONLY public.wallet_owners
    ADD CONSTRAINT wallet_owners_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.wallet_references
    ADD CONSTRAINT wallet_references_financial_space_id_id_key UNIQUE (financial_space_id, id);

ALTER TABLE ONLY public.wallet_references
    ADD CONSTRAINT wallet_references_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.wallets
    ADD CONSTRAINT wallets_financial_space_id_id_key UNIQUE (financial_space_id, id);

ALTER TABLE ONLY public.wallets
    ADD CONSTRAINT wallets_pkey PRIMARY KEY (id);

-- Additional indexes

CREATE UNIQUE INDEX ai_connections_active_client ON public.ai_connections USING btree (actor_id, client_id) WHERE ((revoked_at IS NULL) AND (personal_access_token_id IS NULL));

CREATE UNIQUE INDEX ai_connections_pat ON public.ai_connections USING btree (financial_space_id, personal_access_token_id) WHERE (personal_access_token_id IS NOT NULL);

CREATE INDEX bank_account_sync_due ON public.bank_account_links USING btree (financial_space_id, owner_user_id, next_sync_at) WHERE ((account_id IS NOT NULL) AND (sync_interval_hours IS NOT NULL));

CREATE INDEX bank_history_rows_fallback ON public.bank_history_rows USING btree (financial_space_id, run_id, identity_base);

CREATE INDEX categories_manual_order ON public.categories USING btree (financial_space_id, sort_order, id);

CREATE INDEX categories_parent_idx ON public.categories USING btree (financial_space_id, parent_id);

CREATE UNIQUE INDEX crypto_connections_active_wallet ON public.crypto_connections USING btree (financial_space_id, owner_user_id, kind, chain, account_identity) WHERE (revoked_at IS NULL);

CREATE INDEX identity_audit_user_action_time ON public.identity_audit_events USING btree (user_id, action, created_at DESC);

CREATE INDEX identity_logout_session_idx ON public.identity_logout_events USING btree (issuer, provider_session_id);

CREATE INDEX identity_logout_subject_idx ON public.identity_logout_events USING btree (issuer, subject);

CREATE INDEX import_drafts_space_expiry ON public.import_drafts USING btree (financial_space_id, expires_at);

CREATE INDEX journal_revisions_effective_date ON public.journal_entry_revisions USING btree (financial_space_id, effective_date, journal_entry_id);

CREATE INDEX market_observations_lookup ON public.market_observations USING btree (instrument_id, series, observed_at DESC);

CREATE INDEX market_refresh_due ON public.market_refresh_jobs USING btree (next_attempt_at);

CREATE INDEX postings_account_revision ON public.postings USING btree (financial_space_id, account_id, revision_id);

CREATE INDEX price_observations_selection ON public.price_observations USING btree (financial_space_id, base_asset_id, quote_asset_id, priority, observed_at DESC, id);

CREATE UNIQUE INDEX service_provider_name_identity ON public.service_providers USING btree (financial_space_id, lower(btrim(name)));

CREATE INDEX sessions_identity_idx ON public.sessions USING btree (identity_issuer, identity_session_id);

CREATE INDEX sessions_user_id_idx ON public.sessions USING btree (user_id);

CREATE INDEX sessions_user_seen ON public.sessions USING btree (user_id, last_seen_at DESC);

CREATE INDEX space_invitations_recipient ON public.space_invitations USING btree (recipient_email, expires_at);

CREATE UNIQUE INDEX users_deleted_identity ON public.users USING btree (deleted_identity_digest) WHERE (deleted_identity_digest IS NOT NULL);

CREATE UNIQUE INDEX users_identity_key ON public.users USING btree (identity_issuer, identity_subject) WHERE (identity_issuer IS NOT NULL);

CREATE UNIQUE INDEX users_single_owner_key ON public.users USING btree (is_owner) WHERE is_owner;

CREATE UNIQUE INDEX users_username_key ON public.users USING btree (username);

CREATE UNIQUE INDEX wallet_asset_role_identity ON public.accounts USING btree (financial_space_id, wallet_id, asset_id, accounting_role) WHERE (wallet_id IS NOT NULL);

CREATE UNIQUE INDEX wallet_reference_address_identity ON public.wallet_references USING btree (financial_space_id, network, address) WHERE (kind = 'address'::text);

-- Triggers

CREATE TRIGGER accounts_referenced_structure_immutable BEFORE UPDATE ON public.accounts FOR EACH ROW EXECUTE FUNCTION public.valtally_guard_referenced_account_structure();

CREATE TRIGGER ai_connection_live_actor BEFORE INSERT OR UPDATE ON public.ai_connections FOR EACH ROW EXECUTE FUNCTION public.valtally_require_live_actor('actor_id');

CREATE TRIGGER ai_connections_member BEFORE INSERT OR UPDATE OF financial_space_id, actor_id, revoked_at ON public.ai_connections FOR EACH ROW EXECUTE FUNCTION public.valtally_require_active_credential_member('actor_id');

CREATE TRIGGER assets_referenced_identity_immutable BEFORE UPDATE ON public.assets FOR EACH ROW EXECUTE FUNCTION public.valtally_guard_referenced_asset_identity();

CREATE TRIGGER available_bank_account BEFORE INSERT OR UPDATE OF account_id ON public.bank_account_links FOR EACH ROW EXECUTE FUNCTION public.valtally_require_available_account('account_id');

CREATE TRIGGER available_bank_history_account BEFORE INSERT OR UPDATE OF account_id ON public.bank_history_links FOR EACH ROW EXECUTE FUNCTION public.valtally_require_available_account('account_id');

CREATE TRIGGER available_crypto_binding BEFORE INSERT OR UPDATE ON public.crypto_account_bindings FOR EACH ROW EXECUTE FUNCTION public.valtally_require_available_account('account_id');

CREATE TRIGGER available_debt_account BEFORE INSERT OR UPDATE ON public.debts FOR EACH ROW EXECUTE FUNCTION public.valtally_require_available_account('account_id');

CREATE TRIGGER available_import_account BEFORE INSERT OR UPDATE ON public.import_resource_mappings FOR EACH ROW EXECUTE FUNCTION public.valtally_require_available_account('account_id');

CREATE TRIGGER available_opening_account BEFORE INSERT ON public.journal_entries FOR EACH ROW EXECUTE FUNCTION public.valtally_require_available_account('opening_account_id');

CREATE TRIGGER available_posting_account BEFORE INSERT ON public.postings FOR EACH ROW EXECUTE FUNCTION public.valtally_require_available_account('account_id');

CREATE TRIGGER available_revision_accounts BEFORE INSERT ON public.journal_entry_revisions FOR EACH ROW EXECUTE FUNCTION public.valtally_require_available_account('opening_account_id', 'transfer_source_account_id', 'transfer_destination_account_id');

CREATE TRIGGER available_schedule_account BEFORE INSERT OR UPDATE ON public.payment_schedules FOR EACH ROW EXECUTE FUNCTION public.valtally_require_available_account('account_id', 'destination_account_id');

CREATE TRIGGER bank_authorization_live_actor BEFORE INSERT OR UPDATE ON public.bank_authorizations FOR EACH ROW EXECUTE FUNCTION public.valtally_require_live_actor('owner_user_id');

CREATE TRIGGER bank_balances_live_actor BEFORE INSERT OR UPDATE ON public.bank_balances FOR EACH ROW EXECUTE FUNCTION public.valtally_require_live_actor('owner_user_id');

CREATE TRIGGER bank_connection_live_actor BEFORE INSERT OR UPDATE ON public.bank_connections FOR EACH ROW EXECUTE FUNCTION public.valtally_require_live_actor('owner_user_id');

CREATE TRIGGER bank_credential_live_actor BEFORE INSERT OR UPDATE ON public.bank_provider_credentials FOR EACH ROW EXECUTE FUNCTION public.valtally_require_live_actor('owner_user_id');

CREATE TRIGGER bank_history_links_live_actor BEFORE INSERT OR UPDATE ON public.bank_history_links FOR EACH ROW EXECUTE FUNCTION public.valtally_require_live_actor('owner_user_id');

CREATE TRIGGER bank_history_rows_live_actor BEFORE INSERT OR UPDATE ON public.bank_history_rows FOR EACH ROW EXECUTE FUNCTION public.valtally_require_live_actor('owner_user_id');

CREATE TRIGGER bank_history_runs_live_actor BEFORE INSERT OR UPDATE ON public.bank_history_runs FOR EACH ROW EXECUTE FUNCTION public.valtally_require_live_actor('owner_user_id');

CREATE TRIGGER bank_link_live_actor BEFORE INSERT OR UPDATE ON public.bank_account_links FOR EACH ROW EXECUTE FUNCTION public.valtally_require_live_actor('owner_user_id');

CREATE TRIGGER billing_live_actor BEFORE INSERT ON public.account_billing FOR EACH ROW EXECUTE FUNCTION public.valtally_require_live_actor('user_id');

CREATE TRIGGER categories_parent_check BEFORE INSERT OR UPDATE OF parent_id, direction ON public.categories FOR EACH ROW EXECUTE FUNCTION public.valtally_check_category_parent();

CREATE TRIGGER crypto_alias_live_actor BEFORE INSERT ON public.crypto_source_aliases FOR EACH ROW EXECUTE FUNCTION public.valtally_require_live_actor('owner_user_id');

CREATE TRIGGER crypto_assets_live_actor BEFORE INSERT OR UPDATE ON public.crypto_assets FOR EACH ROW EXECUTE FUNCTION public.valtally_require_live_actor('owner_user_id');

CREATE TRIGGER crypto_connection_live_actor BEFORE INSERT OR UPDATE ON public.crypto_connections FOR EACH ROW EXECUTE FUNCTION public.valtally_require_live_actor('owner_user_id');

CREATE TRIGGER crypto_history_live_actor BEFORE INSERT OR UPDATE ON public.crypto_history FOR EACH ROW EXECUTE FUNCTION public.valtally_require_live_actor('owner_user_id');

CREATE TRIGGER crypto_prices_live_actor BEFORE INSERT OR UPDATE ON public.crypto_prices FOR EACH ROW EXECUTE FUNCTION public.valtally_require_live_actor('owner_user_id');

CREATE TRIGGER crypto_review_live_actor BEFORE INSERT OR UPDATE ON public.crypto_account_bindings FOR EACH ROW EXECUTE FUNCTION public.valtally_require_live_actor('owner_user_id');

CREATE TRIGGER crypto_review_live_actor BEFORE INSERT OR UPDATE ON public.crypto_review_decisions FOR EACH ROW EXECUTE FUNCTION public.valtally_require_live_actor('owner_user_id');

CREATE TRIGGER crypto_review_live_actor BEFORE INSERT OR UPDATE ON public.crypto_review_entries FOR EACH ROW EXECUTE FUNCTION public.valtally_require_live_actor('owner_user_id');

CREATE TRIGGER crypto_sender_live_actor BEFORE INSERT OR UPDATE ON public.crypto_sender_lookups FOR EACH ROW EXECUTE FUNCTION public.valtally_require_live_actor('owner_user_id');

CREATE TRIGGER erase_access_grants AFTER UPDATE OF deleted_at ON public.users FOR EACH ROW WHEN (((old.deleted_at IS NULL) AND (new.deleted_at IS NOT NULL))) EXECUTE FUNCTION public.valtally_erase_access_grants();

CREATE TRIGGER guard_deleted_account BEFORE UPDATE ON public.accounts FOR EACH ROW EXECUTE FUNCTION public.valtally_guard_deleted_account();

CREATE TRIGGER journal_entry_identity_immutable BEFORE DELETE OR UPDATE ON public.journal_entries FOR EACH ROW EXECUTE FUNCTION public.valtally_guard_stable_entry();

CREATE CONSTRAINT TRIGGER journal_entry_pointer_guard AFTER INSERT OR UPDATE ON public.journal_entries DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.valtally_validate_revision_chain();

CREATE CONSTRAINT TRIGGER journal_entry_revisions_balance_guard AFTER INSERT ON public.journal_entry_revisions DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.valtally_validate_posted_revision();

CREATE TRIGGER journal_entry_revisions_immutable BEFORE DELETE OR UPDATE ON public.journal_entry_revisions FOR EACH ROW EXECUTE FUNCTION public.valtally_reject_ledger_history_change();

CREATE CONSTRAINT TRIGGER journal_revision_chain_guard AFTER INSERT ON public.journal_entry_revisions DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.valtally_validate_revision_chain();

CREATE CONSTRAINT TRIGGER journal_revision_fee_balanced AFTER INSERT ON public.journal_entry_revisions DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.valtally_validate_transfer_fee();

CREATE TRIGGER journal_revision_fields_immutable BEFORE INSERT OR DELETE OR UPDATE ON public.journal_revision_fields FOR EACH ROW EXECUTE FUNCTION public.valtally_guard_revision_fields();

CREATE CONSTRAINT TRIGGER journal_revision_items_balanced AFTER INSERT ON public.journal_revision_items DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.valtally_validate_revision_items();

CREATE TRIGGER journal_revision_items_immutable BEFORE INSERT OR DELETE OR UPDATE ON public.journal_revision_items FOR EACH ROW EXECUTE FUNCTION public.valtally_guard_revision_fields();

CREATE TRIGGER journal_revision_tags_immutable BEFORE DELETE OR UPDATE ON public.journal_revision_tags FOR EACH ROW EXECUTE FUNCTION public.valtally_reject_ledger_history_change();

CREATE TRIGGER membership_live_actor BEFORE INSERT ON public.financial_space_members FOR EACH ROW EXECUTE FUNCTION public.valtally_require_live_actor('user_id');

CREATE TRIGGER pat_live_actor BEFORE INSERT OR UPDATE ON public.personal_access_tokens FOR EACH ROW EXECUTE FUNCTION public.valtally_require_live_actor('created_by');

CREATE TRIGGER personal_access_tokens_lifecycle_guard BEFORE UPDATE ON public.personal_access_tokens FOR EACH ROW EXECUTE FUNCTION public.valtally_guard_pat_lifecycle();

CREATE TRIGGER personal_access_tokens_member BEFORE INSERT OR UPDATE OF financial_space_id, created_by, revoked_at ON public.personal_access_tokens FOR EACH ROW EXECUTE FUNCTION public.valtally_require_active_credential_member('created_by');

CREATE TRIGGER plugin_grant_live_actor BEFORE INSERT OR UPDATE ON public.account_plugin_grants FOR EACH ROW EXECUTE FUNCTION public.valtally_require_live_actor('user_id');

CREATE TRIGGER posting_snapshot_append AFTER INSERT ON public.postings REFERENCING NEW TABLE AS inserted_snapshots FOR EACH STATEMENT EXECUTE FUNCTION public.valtally_guard_revision_append();

CREATE TRIGGER postings_balance_guard AFTER INSERT ON public.postings REFERENCING NEW TABLE AS inserted_postings FOR EACH STATEMENT EXECUTE FUNCTION public.valtally_validate_posting_batch();

CREATE TRIGGER postings_immutable BEFORE DELETE OR UPDATE ON public.postings FOR EACH ROW EXECUTE FUNCTION public.valtally_reject_ledger_history_change();

CREATE TRIGGER pro_grant_live_actor BEFORE INSERT OR UPDATE ON public.account_pro_grants FOR EACH ROW EXECUTE FUNCTION public.valtally_require_live_actor('user_id');

CREATE TRIGGER redact_deleted_crypto_connection BEFORE UPDATE ON public.crypto_connections FOR EACH ROW EXECUTE FUNCTION public.valtally_redact_deleted_crypto_connection();

CREATE TRIGGER session_live_actor BEFORE INSERT ON public.sessions FOR EACH ROW EXECUTE FUNCTION public.valtally_require_live_actor('user_id');

CREATE TRIGGER tag_snapshot_append AFTER INSERT ON public.journal_revision_tags REFERENCING NEW TABLE AS inserted_snapshots FOR EACH STATEMENT EXECUTE FUNCTION public.valtally_guard_revision_append();

-- Foreign keys

ALTER TABLE ONLY public.account_billing_events
    ADD CONSTRAINT account_billing_events_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.account_billing(user_id);

ALTER TABLE ONLY public.account_billing_mappings
    ADD CONSTRAINT account_billing_mappings_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id);

ALTER TABLE ONLY public.account_billing
    ADD CONSTRAINT account_billing_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id);

ALTER TABLE ONLY public.account_deletion_jobs
    ADD CONSTRAINT account_deletion_jobs_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id);

ALTER TABLE ONLY public.account_owners
    ADD CONSTRAINT account_owners_financial_space_id_account_id_fkey FOREIGN KEY (financial_space_id, account_id) REFERENCES public.accounts(financial_space_id, id) DEFERRABLE;

ALTER TABLE ONLY public.account_owners
    ADD CONSTRAINT account_owners_financial_space_id_person_id_fkey FOREIGN KEY (financial_space_id, person_id) REFERENCES public.household_people(financial_space_id, id) DEFERRABLE;

ALTER TABLE ONLY public.account_owners
    ADD CONSTRAINT account_owners_space_erasure_fkey FOREIGN KEY (financial_space_id) REFERENCES public.financial_spaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.account_plugin_grants
    ADD CONSTRAINT account_plugin_grants_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id);

ALTER TABLE ONLY public.account_pro_grants
    ADD CONSTRAINT account_pro_grants_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id);

ALTER TABLE ONLY public.accounts
    ADD CONSTRAINT account_service_ownership FOREIGN KEY (financial_space_id, service_id) REFERENCES public.financial_services(financial_space_id, id) DEFERRABLE;

ALTER TABLE ONLY public.accounts
    ADD CONSTRAINT account_wallet_ownership FOREIGN KEY (financial_space_id, wallet_id) REFERENCES public.wallets(financial_space_id, id) DEFERRABLE;

ALTER TABLE ONLY public.accounts
    ADD CONSTRAINT accounts_asset_ownership_fkey FOREIGN KEY (financial_space_id, asset_id) REFERENCES public.assets(financial_space_id, id) DEFERRABLE;

ALTER TABLE ONLY public.accounts
    ADD CONSTRAINT accounts_space_erasure_fkey FOREIGN KEY (financial_space_id) REFERENCES public.financial_spaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.ai_connection_events
    ADD CONSTRAINT ai_connection_events_financial_space_id_actor_id_fkey FOREIGN KEY (financial_space_id, actor_id) REFERENCES public.financial_space_members(financial_space_id, user_id) DEFERRABLE;

ALTER TABLE ONLY public.ai_connection_events
    ADD CONSTRAINT ai_connection_events_financial_space_id_connection_id_fkey FOREIGN KEY (financial_space_id, connection_id) REFERENCES public.ai_connections(financial_space_id, id) DEFERRABLE;

ALTER TABLE ONLY public.ai_connection_events
    ADD CONSTRAINT ai_connection_events_space_erasure_fkey FOREIGN KEY (financial_space_id) REFERENCES public.financial_spaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.ai_connections
    ADD CONSTRAINT ai_connection_pat_owner FOREIGN KEY (financial_space_id, actor_id, personal_access_token_id) REFERENCES public.personal_access_tokens(financial_space_id, created_by, id) ON DELETE CASCADE;

ALTER TABLE ONLY public.ai_connections
    ADD CONSTRAINT ai_connections_financial_space_id_actor_id_fkey FOREIGN KEY (financial_space_id, actor_id) REFERENCES public.financial_space_members(financial_space_id, user_id) DEFERRABLE;

ALTER TABLE ONLY public.ai_connections
    ADD CONSTRAINT ai_connections_space_erasure_fkey FOREIGN KEY (financial_space_id) REFERENCES public.financial_spaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.assets
    ADD CONSTRAINT assets_manual_quote_owner FOREIGN KEY (financial_space_id, manual_quote_asset_id) REFERENCES public.assets(financial_space_id, id) DEFERRABLE;

ALTER TABLE ONLY public.assets
    ADD CONSTRAINT assets_space_erasure_fkey FOREIGN KEY (financial_space_id) REFERENCES public.financial_spaces(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE ONLY public.audit_events
    ADD CONSTRAINT audit_ai_connection_owner FOREIGN KEY (financial_space_id, authentication_ai_connection_id) REFERENCES public.ai_connections(financial_space_id, id) DEFERRABLE;

ALTER TABLE ONLY public.audit_events
    ADD CONSTRAINT audit_events_account_fkey FOREIGN KEY (financial_space_id, account_target_id) REFERENCES public.accounts(financial_space_id, id) DEFERRABLE;

ALTER TABLE ONLY public.audit_events
    ADD CONSTRAINT audit_events_actor_membership_fkey FOREIGN KEY (financial_space_id, actor_id) REFERENCES public.financial_space_members(financial_space_id, user_id) DEFERRABLE;

ALTER TABLE ONLY public.audit_events
    ADD CONSTRAINT audit_events_asset_command_fkey FOREIGN KEY (financial_space_id, asset_command_correlation_id) REFERENCES public.mutation_results(financial_space_id, id) DEFERRABLE;

ALTER TABLE ONLY public.audit_events
    ADD CONSTRAINT audit_events_asset_fkey FOREIGN KEY (financial_space_id, asset_target_id) REFERENCES public.assets(financial_space_id, id) DEFERRABLE;

ALTER TABLE ONLY public.audit_events
    ADD CONSTRAINT audit_events_authentication_personal_access_token_fkey FOREIGN KEY (financial_space_id, authentication_personal_access_token_id) REFERENCES public.personal_access_tokens(financial_space_id, id) DEFERRABLE;

ALTER TABLE ONLY public.audit_events
    ADD CONSTRAINT audit_events_bank_authorization_fkey FOREIGN KEY (financial_space_id, bank_authorization_ref_id) REFERENCES public.bank_authorizations(financial_space_id, id) DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE ONLY public.audit_events
    ADD CONSTRAINT audit_events_bank_connection_fkey FOREIGN KEY (financial_space_id, bank_connection_ref_id) REFERENCES public.bank_connections(financial_space_id, id) DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE ONLY public.audit_events
    ADD CONSTRAINT audit_events_bank_credential_fkey FOREIGN KEY (financial_space_id, bank_credential_target_id) REFERENCES public.bank_provider_credentials(financial_space_id, id) DEFERRABLE;

ALTER TABLE ONLY public.audit_events
    ADD CONSTRAINT audit_events_budget_fkey FOREIGN KEY (financial_space_id, budget_target_id) REFERENCES public.budget_allocations(financial_space_id, id) DEFERRABLE;

ALTER TABLE ONLY public.audit_events
    ADD CONSTRAINT audit_events_category_fkey FOREIGN KEY (financial_space_id, category_target_id) REFERENCES public.categories(financial_space_id, id) DEFERRABLE;

ALTER TABLE ONLY public.audit_events
    ADD CONSTRAINT audit_events_correlation_fkey FOREIGN KEY (financial_space_id, command_correlation_id) REFERENCES public.mutation_results(financial_space_id, id) DEFERRABLE;

ALTER TABLE ONLY public.audit_events
    ADD CONSTRAINT audit_events_crypto_connection_fkey FOREIGN KEY (financial_space_id, crypto_connection_target_id) REFERENCES public.crypto_connections(financial_space_id, id) DEFERRABLE;

ALTER TABLE ONLY public.audit_events
    ADD CONSTRAINT audit_events_debt_fkey FOREIGN KEY (financial_space_id, debt_target_id) REFERENCES public.debts(financial_space_id, id) DEFERRABLE;

ALTER TABLE ONLY public.audit_events
    ADD CONSTRAINT audit_events_financial_space_id_property_object_target_id_fkey FOREIGN KEY (financial_space_id, property_object_target_id) REFERENCES public.property_objects(financial_space_id, id) DEFERRABLE;

ALTER TABLE ONLY public.audit_events
    ADD CONSTRAINT audit_events_journal_entry_fkey FOREIGN KEY (financial_space_id, journal_entry_target_id) REFERENCES public.journal_entries(financial_space_id, id) DEFERRABLE;

ALTER TABLE ONLY public.audit_events
    ADD CONSTRAINT audit_events_observation_command_fkey FOREIGN KEY (financial_space_id, observation_correlation_id) REFERENCES public.mutation_results(financial_space_id, id) DEFERRABLE;

ALTER TABLE ONLY public.audit_events
    ADD CONSTRAINT audit_events_observation_fkey FOREIGN KEY (financial_space_id, observation_target_id) REFERENCES public.price_observations(financial_space_id, id) DEFERRABLE;

ALTER TABLE ONLY public.audit_events
    ADD CONSTRAINT audit_events_person_fkey FOREIGN KEY (financial_space_id, person_target_id) REFERENCES public.household_people(financial_space_id, id) DEFERRABLE;

ALTER TABLE ONLY public.audit_events
    ADD CONSTRAINT audit_events_personal_access_token_fkey FOREIGN KEY (financial_space_id, personal_access_token_target_id) REFERENCES public.personal_access_tokens(financial_space_id, id) DEFERRABLE;

ALTER TABLE ONLY public.audit_events
    ADD CONSTRAINT audit_events_schedule_fkey FOREIGN KEY (financial_space_id, schedule_target_id) REFERENCES public.payment_schedules(financial_space_id, id) DEFERRABLE;

ALTER TABLE ONLY public.audit_events
    ADD CONSTRAINT audit_events_service_fkey FOREIGN KEY (financial_space_id, service_target_id) REFERENCES public.financial_services(financial_space_id, id) DEFERRABLE;

ALTER TABLE ONLY public.audit_events
    ADD CONSTRAINT audit_events_service_provider_fkey FOREIGN KEY (financial_space_id, service_provider_target_id) REFERENCES public.service_providers(financial_space_id, id) DEFERRABLE;

ALTER TABLE ONLY public.audit_events
    ADD CONSTRAINT audit_events_space_erasure_fkey FOREIGN KEY (financial_space_id) REFERENCES public.financial_spaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.audit_events
    ADD CONSTRAINT audit_events_tag_fkey FOREIGN KEY (financial_space_id, tag_target_id) REFERENCES public.tags(financial_space_id, id) DEFERRABLE;

ALTER TABLE ONLY public.audit_events
    ADD CONSTRAINT audit_events_transaction_field_fkey FOREIGN KEY (financial_space_id, transaction_field_target_id) REFERENCES public.transaction_fields(financial_space_id, id) DEFERRABLE;

ALTER TABLE ONLY public.audit_events
    ADD CONSTRAINT audit_events_wallet_fkey FOREIGN KEY (financial_space_id, wallet_target_id) REFERENCES public.wallets(financial_space_id, id) DEFERRABLE;

ALTER TABLE ONLY public.audit_events
    ADD CONSTRAINT audit_events_wallet_reference_fkey FOREIGN KEY (financial_space_id, wallet_reference_target_id) REFERENCES public.wallet_references(financial_space_id, id) DEFERRABLE;

ALTER TABLE ONLY public.bank_account_links
    ADD CONSTRAINT bank_account_links_financial_space_id_account_id_fkey FOREIGN KEY (financial_space_id, account_id) REFERENCES public.accounts(financial_space_id, id) DEFERRABLE;

ALTER TABLE ONLY public.bank_account_links
    ADD CONSTRAINT bank_account_links_financial_space_id_owner_user_id_connec_fkey FOREIGN KEY (financial_space_id, owner_user_id, connection_id) REFERENCES public.bank_connections(financial_space_id, owner_user_id, id) DEFERRABLE;

ALTER TABLE ONLY public.bank_account_links
    ADD CONSTRAINT bank_account_links_space_erasure_fkey FOREIGN KEY (financial_space_id) REFERENCES public.financial_spaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.bank_authorizations
    ADD CONSTRAINT bank_authorizations_financial_space_id_owner_user_id_conne_fkey FOREIGN KEY (financial_space_id, owner_user_id, connection_id) REFERENCES public.bank_connections(financial_space_id, owner_user_id, id) DEFERRABLE;

ALTER TABLE ONLY public.bank_authorizations
    ADD CONSTRAINT bank_authorizations_financial_space_id_owner_user_id_crede_fkey FOREIGN KEY (financial_space_id, owner_user_id, credential_id) REFERENCES public.bank_provider_credentials(financial_space_id, owner_user_id, id) DEFERRABLE;

ALTER TABLE ONLY public.bank_authorizations
    ADD CONSTRAINT bank_authorizations_space_erasure_fkey FOREIGN KEY (financial_space_id) REFERENCES public.financial_spaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.bank_balances
    ADD CONSTRAINT bank_balances_financial_space_id_owner_user_id_account_lin_fkey FOREIGN KEY (financial_space_id, owner_user_id, account_link_id) REFERENCES public.bank_account_links(financial_space_id, owner_user_id, id) DEFERRABLE;

ALTER TABLE ONLY public.bank_balances
    ADD CONSTRAINT bank_balances_space_erasure_fkey FOREIGN KEY (financial_space_id) REFERENCES public.financial_spaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.bank_connections
    ADD CONSTRAINT bank_connections_financial_space_id_owner_user_id_credenti_fkey FOREIGN KEY (financial_space_id, owner_user_id, credential_id) REFERENCES public.bank_provider_credentials(financial_space_id, owner_user_id, id) DEFERRABLE;

ALTER TABLE ONLY public.bank_connections
    ADD CONSTRAINT bank_connections_financial_space_id_service_id_fkey FOREIGN KEY (financial_space_id, service_id) REFERENCES public.financial_services(financial_space_id, id) DEFERRABLE;

ALTER TABLE ONLY public.bank_connections
    ADD CONSTRAINT bank_connections_space_erasure_fkey FOREIGN KEY (financial_space_id) REFERENCES public.financial_spaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.bank_history_links
    ADD CONSTRAINT bank_history_links_financial_space_id_account_id_fkey FOREIGN KEY (financial_space_id, account_id) REFERENCES public.accounts(financial_space_id, id) DEFERRABLE;

ALTER TABLE ONLY public.bank_history_links
    ADD CONSTRAINT bank_history_links_financial_space_id_journal_entry_id_rev_fkey FOREIGN KEY (financial_space_id, journal_entry_id, revision_id) REFERENCES public.journal_entry_revisions(financial_space_id, journal_entry_id, id) DEFERRABLE;

ALTER TABLE ONLY public.bank_history_links
    ADD CONSTRAINT bank_history_links_financial_space_id_owner_user_id_row_id_fkey FOREIGN KEY (financial_space_id, owner_user_id, row_id) REFERENCES public.bank_history_rows(financial_space_id, owner_user_id, id) DEFERRABLE;

ALTER TABLE ONLY public.bank_history_links
    ADD CONSTRAINT bank_history_links_space_erasure_fkey FOREIGN KEY (financial_space_id) REFERENCES public.financial_spaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.bank_history_rows
    ADD CONSTRAINT bank_history_rows_financial_space_id_owner_user_id_run_id_fkey FOREIGN KEY (financial_space_id, owner_user_id, run_id) REFERENCES public.bank_history_runs(financial_space_id, owner_user_id, id) DEFERRABLE;

ALTER TABLE ONLY public.bank_history_rows
    ADD CONSTRAINT bank_history_rows_space_erasure_fkey FOREIGN KEY (financial_space_id) REFERENCES public.financial_spaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.bank_history_runs
    ADD CONSTRAINT bank_history_runs_financial_space_id_owner_user_id_account_fkey FOREIGN KEY (financial_space_id, owner_user_id, account_link_id) REFERENCES public.bank_account_links(financial_space_id, owner_user_id, id) DEFERRABLE;

ALTER TABLE ONLY public.bank_history_runs
    ADD CONSTRAINT bank_history_runs_space_erasure_fkey FOREIGN KEY (financial_space_id) REFERENCES public.financial_spaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.bank_import_identity_keys
    ADD CONSTRAINT bank_import_identity_keys_financial_space_id_fkey FOREIGN KEY (financial_space_id) REFERENCES public.financial_spaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.bank_import_identity_keys
    ADD CONSTRAINT bank_import_identity_keys_financial_space_id_owner_user_id_fkey FOREIGN KEY (financial_space_id, owner_user_id) REFERENCES public.financial_space_members(financial_space_id, user_id);

ALTER TABLE ONLY public.bank_provider_credentials
    ADD CONSTRAINT bank_provider_credentials_financial_space_id_owner_user_id_fkey FOREIGN KEY (financial_space_id, owner_user_id) REFERENCES public.financial_space_members(financial_space_id, user_id) DEFERRABLE;

ALTER TABLE ONLY public.bank_provider_credentials
    ADD CONSTRAINT bank_provider_credentials_space_erasure_fkey FOREIGN KEY (financial_space_id) REFERENCES public.financial_spaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.bank_account_links
    ADD CONSTRAINT bank_sync_run_owner FOREIGN KEY (financial_space_id, owner_user_id, sync_run_id) REFERENCES public.bank_history_runs(financial_space_id, owner_user_id, id) DEFERRABLE;

ALTER TABLE ONLY public.budget_allocations
    ADD CONSTRAINT budget_allocations_financial_space_id_asset_id_fkey FOREIGN KEY (financial_space_id, asset_id) REFERENCES public.assets(financial_space_id, id) DEFERRABLE;

ALTER TABLE ONLY public.budget_allocations
    ADD CONSTRAINT budget_allocations_financial_space_id_category_id_fkey FOREIGN KEY (financial_space_id, category_id) REFERENCES public.categories(financial_space_id, id) DEFERRABLE;

ALTER TABLE ONLY public.budget_allocations
    ADD CONSTRAINT budget_allocations_space_erasure_fkey FOREIGN KEY (financial_space_id) REFERENCES public.financial_spaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.budget_members
    ADD CONSTRAINT budget_members_financial_space_id_budget_id_fkey FOREIGN KEY (financial_space_id, budget_id) REFERENCES public.budget_allocations(financial_space_id, id) DEFERRABLE;

ALTER TABLE ONLY public.budget_members
    ADD CONSTRAINT budget_members_financial_space_id_category_id_fkey FOREIGN KEY (financial_space_id, category_id) REFERENCES public.categories(financial_space_id, id) DEFERRABLE;

ALTER TABLE ONLY public.budget_members
    ADD CONSTRAINT budget_members_space_erasure_fkey FOREIGN KEY (financial_space_id) REFERENCES public.financial_spaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.categories
    ADD CONSTRAINT categories_parent_owner FOREIGN KEY (financial_space_id, parent_id) REFERENCES public.categories(financial_space_id, id) DEFERRABLE;

ALTER TABLE ONLY public.categories
    ADD CONSTRAINT categories_space_erasure_fkey FOREIGN KEY (financial_space_id) REFERENCES public.financial_spaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.category_backing_accounts
    ADD CONSTRAINT category_backing_accounts_account_fkey FOREIGN KEY (financial_space_id, account_id, asset_id, category_direction, account_visibility) REFERENCES public.accounts(financial_space_id, id, asset_id, accounting_role, visibility) DEFERRABLE;

ALTER TABLE ONLY public.category_backing_accounts
    ADD CONSTRAINT category_backing_accounts_category_fkey FOREIGN KEY (financial_space_id, category_id, category_direction) REFERENCES public.categories(financial_space_id, id, direction) DEFERRABLE;

ALTER TABLE ONLY public.category_backing_accounts
    ADD CONSTRAINT category_backing_accounts_space_erasure_fkey FOREIGN KEY (financial_space_id) REFERENCES public.financial_spaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.crypto_account_bindings
    ADD CONSTRAINT crypto_account_bindings_financial_space_id_account_id_fkey FOREIGN KEY (financial_space_id, account_id) REFERENCES public.accounts(financial_space_id, id) DEFERRABLE;

ALTER TABLE ONLY public.crypto_account_bindings
    ADD CONSTRAINT crypto_account_bindings_financial_space_id_connection_id_s_fkey FOREIGN KEY (financial_space_id, connection_id, source_asset_id) REFERENCES public.crypto_assets(financial_space_id, connection_id, asset_id) ON DELETE CASCADE;

ALTER TABLE ONLY public.crypto_account_bindings
    ADD CONSTRAINT crypto_account_bindings_financial_space_id_fkey FOREIGN KEY (financial_space_id) REFERENCES public.financial_spaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.crypto_account_bindings
    ADD CONSTRAINT crypto_account_bindings_financial_space_id_owner_user_id_c_fkey FOREIGN KEY (financial_space_id, owner_user_id, connection_id) REFERENCES public.crypto_connections(financial_space_id, owner_user_id, id) DEFERRABLE;

ALTER TABLE ONLY public.crypto_assets
    ADD CONSTRAINT crypto_assets_financial_space_id_owner_user_id_connection__fkey FOREIGN KEY (financial_space_id, owner_user_id, connection_id) REFERENCES public.crypto_connections(financial_space_id, owner_user_id, id) DEFERRABLE;

ALTER TABLE ONLY public.crypto_assets
    ADD CONSTRAINT crypto_assets_space_erasure_fkey FOREIGN KEY (financial_space_id) REFERENCES public.financial_spaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.crypto_connections
    ADD CONSTRAINT crypto_connections_financial_space_id_owner_user_id_fkey FOREIGN KEY (financial_space_id, owner_user_id) REFERENCES public.financial_space_members(financial_space_id, user_id) DEFERRABLE;

ALTER TABLE ONLY public.crypto_connections
    ADD CONSTRAINT crypto_connections_space_erasure_fkey FOREIGN KEY (financial_space_id) REFERENCES public.financial_spaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.crypto_history
    ADD CONSTRAINT crypto_history_financial_space_id_owner_user_id_connection_fkey FOREIGN KEY (financial_space_id, owner_user_id, connection_id) REFERENCES public.crypto_connections(financial_space_id, owner_user_id, id) DEFERRABLE;

ALTER TABLE ONLY public.crypto_history
    ADD CONSTRAINT crypto_history_space_erasure_fkey FOREIGN KEY (financial_space_id) REFERENCES public.financial_spaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.crypto_prices
    ADD CONSTRAINT crypto_prices_financial_space_id_connection_id_asset_id_fkey FOREIGN KEY (financial_space_id, connection_id, asset_id) REFERENCES public.crypto_assets(financial_space_id, connection_id, asset_id) DEFERRABLE;

ALTER TABLE ONLY public.crypto_prices
    ADD CONSTRAINT crypto_prices_financial_space_id_owner_user_id_connection__fkey FOREIGN KEY (financial_space_id, owner_user_id, connection_id) REFERENCES public.crypto_connections(financial_space_id, owner_user_id, id) DEFERRABLE;

ALTER TABLE ONLY public.crypto_prices
    ADD CONSTRAINT crypto_prices_space_erasure_fkey FOREIGN KEY (financial_space_id) REFERENCES public.financial_spaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.crypto_review_decisions
    ADD CONSTRAINT crypto_review_decisions_financial_space_id_command_id_fkey FOREIGN KEY (financial_space_id, command_id) REFERENCES public.mutation_results(financial_space_id, id) DEFERRABLE;

ALTER TABLE ONLY public.crypto_review_decisions
    ADD CONSTRAINT crypto_review_decisions_financial_space_id_fkey FOREIGN KEY (financial_space_id) REFERENCES public.financial_spaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.crypto_review_decisions
    ADD CONSTRAINT crypto_review_decisions_financial_space_id_owner_user_id_c_fkey FOREIGN KEY (financial_space_id, owner_user_id, connection_id) REFERENCES public.crypto_connections(financial_space_id, owner_user_id, id) DEFERRABLE;

ALTER TABLE ONLY public.crypto_review_entries
    ADD CONSTRAINT crypto_review_entries_financial_space_id_fkey FOREIGN KEY (financial_space_id) REFERENCES public.financial_spaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.crypto_review_entries
    ADD CONSTRAINT crypto_review_entries_financial_space_id_journal_entry_id__fkey FOREIGN KEY (financial_space_id, journal_entry_id, revision_id) REFERENCES public.journal_entry_revisions(financial_space_id, journal_entry_id, id) DEFERRABLE;

ALTER TABLE ONLY public.crypto_review_entries
    ADD CONSTRAINT crypto_review_entries_financial_space_id_owner_user_id_sou_fkey FOREIGN KEY (financial_space_id, owner_user_id, source_identity) REFERENCES public.crypto_review_decisions(financial_space_id, owner_user_id, source_identity) DEFERRABLE;

ALTER TABLE ONLY public.crypto_sender_lookups
    ADD CONSTRAINT crypto_sender_lookups_financial_space_id_connection_id_tra_fkey FOREIGN KEY (financial_space_id, connection_id, transaction_id, revision) REFERENCES public.crypto_history(financial_space_id, connection_id, transaction_id, revision) ON DELETE CASCADE;

ALTER TABLE ONLY public.crypto_sender_lookups
    ADD CONSTRAINT crypto_sender_lookups_financial_space_id_owner_user_id_con_fkey FOREIGN KEY (financial_space_id, owner_user_id, connection_id) REFERENCES public.crypto_connections(financial_space_id, owner_user_id, id);

ALTER TABLE ONLY public.crypto_source_aliases
    ADD CONSTRAINT crypto_source_aliases_financial_space_id_fkey FOREIGN KEY (financial_space_id) REFERENCES public.financial_spaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.csv_import_identity_keys
    ADD CONSTRAINT csv_import_identity_keys_financial_space_id_fkey FOREIGN KEY (financial_space_id) REFERENCES public.financial_spaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.debts
    ADD CONSTRAINT debts_financial_space_id_account_id_fkey FOREIGN KEY (financial_space_id, account_id) REFERENCES public.accounts(financial_space_id, id) DEFERRABLE;

ALTER TABLE ONLY public.debts
    ADD CONSTRAINT debts_space_erasure_fkey FOREIGN KEY (financial_space_id) REFERENCES public.financial_spaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.financial_services
    ADD CONSTRAINT financial_service_custom_provider_ownership FOREIGN KEY (financial_space_id, custom_provider_id) REFERENCES public.service_providers(financial_space_id, id) DEFERRABLE;

ALTER TABLE ONLY public.financial_services
    ADD CONSTRAINT financial_services_space_erasure_fkey FOREIGN KEY (financial_space_id) REFERENCES public.financial_spaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.financial_space_members
    ADD CONSTRAINT financial_space_members_space_erasure_fkey FOREIGN KEY (financial_space_id) REFERENCES public.financial_spaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.financial_space_members
    ADD CONSTRAINT financial_space_members_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.financial_spaces
    ADD CONSTRAINT financial_spaces_base_asset_fkey FOREIGN KEY (id, base_asset_id, base_asset_kind) REFERENCES public.assets(financial_space_id, id, kind);

ALTER TABLE ONLY public.household_people
    ADD CONSTRAINT household_people_space_erasure_fkey FOREIGN KEY (financial_space_id) REFERENCES public.financial_spaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.identity_audit_events
    ADD CONSTRAINT identity_audit_events_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id);

ALTER TABLE ONLY public.import_candidates
    ADD CONSTRAINT import_candidates_financial_space_id_draft_id_fkey FOREIGN KEY (financial_space_id, draft_id) REFERENCES public.import_drafts(financial_space_id, id) ON DELETE CASCADE;

ALTER TABLE ONLY public.import_candidates
    ADD CONSTRAINT import_candidates_space_erasure_fkey FOREIGN KEY (financial_space_id) REFERENCES public.financial_spaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.import_draft_commands
    ADD CONSTRAINT import_draft_commands_financial_space_id_actor_id_fkey FOREIGN KEY (financial_space_id, actor_id) REFERENCES public.financial_space_members(financial_space_id, user_id) DEFERRABLE;

ALTER TABLE ONLY public.import_draft_commands
    ADD CONSTRAINT import_draft_commands_financial_space_id_draft_id_fkey FOREIGN KEY (financial_space_id, draft_id) REFERENCES public.import_drafts(financial_space_id, id) ON DELETE CASCADE;

ALTER TABLE ONLY public.import_draft_commands
    ADD CONSTRAINT import_draft_commands_space_erasure_fkey FOREIGN KEY (financial_space_id) REFERENCES public.financial_spaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.import_drafts
    ADD CONSTRAINT import_drafts_financial_space_id_session_id_fkey FOREIGN KEY (financial_space_id, session_id) REFERENCES public.import_sessions(financial_space_id, id) ON DELETE CASCADE;

ALTER TABLE ONLY public.import_drafts
    ADD CONSTRAINT import_drafts_space_erasure_fkey FOREIGN KEY (financial_space_id) REFERENCES public.financial_spaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.import_proposals
    ADD CONSTRAINT import_proposals_financial_space_id_draft_id_fkey FOREIGN KEY (financial_space_id, draft_id) REFERENCES public.import_drafts(financial_space_id, id) ON DELETE CASCADE;

ALTER TABLE ONLY public.import_proposals
    ADD CONSTRAINT import_proposals_space_erasure_fkey FOREIGN KEY (financial_space_id) REFERENCES public.financial_spaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.import_resource_mappings
    ADD CONSTRAINT import_resource_mappings_financial_space_id_account_id_fkey FOREIGN KEY (financial_space_id, account_id) REFERENCES public.accounts(financial_space_id, id) DEFERRABLE;

ALTER TABLE ONLY public.import_resource_mappings
    ADD CONSTRAINT import_resource_mappings_financial_space_id_asset_id_fkey FOREIGN KEY (financial_space_id, asset_id) REFERENCES public.assets(financial_space_id, id) DEFERRABLE;

ALTER TABLE ONLY public.import_resource_mappings
    ADD CONSTRAINT import_resource_mappings_financial_space_id_category_id_fkey FOREIGN KEY (financial_space_id, category_id) REFERENCES public.categories(financial_space_id, id) DEFERRABLE;

ALTER TABLE ONLY public.import_resource_mappings
    ADD CONSTRAINT import_resource_mappings_financial_space_id_tag_id_fkey FOREIGN KEY (financial_space_id, tag_id) REFERENCES public.tags(financial_space_id, id) DEFERRABLE;

ALTER TABLE ONLY public.import_resource_mappings
    ADD CONSTRAINT import_resource_mappings_space_erasure_fkey FOREIGN KEY (financial_space_id) REFERENCES public.financial_spaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.import_results
    ADD CONSTRAINT import_results_space_erasure_fkey FOREIGN KEY (financial_space_id) REFERENCES public.financial_spaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.import_sessions
    ADD CONSTRAINT import_sessions_actor_id_fkey FOREIGN KEY (actor_id) REFERENCES public.users(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.import_sessions
    ADD CONSTRAINT import_sessions_financial_space_id_fkey FOREIGN KEY (financial_space_id) REFERENCES public.financial_spaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.import_source_links
    ADD CONSTRAINT import_source_links_financial_space_id_import_result_id_fkey FOREIGN KEY (financial_space_id, import_result_id) REFERENCES public.import_results(financial_space_id, id) DEFERRABLE;

ALTER TABLE ONLY public.import_source_links
    ADD CONSTRAINT import_source_links_financial_space_id_journal_entry_id_re_fkey FOREIGN KEY (financial_space_id, journal_entry_id, revision_id) REFERENCES public.journal_entry_revisions(financial_space_id, journal_entry_id, id) DEFERRABLE;

ALTER TABLE ONLY public.import_source_links
    ADD CONSTRAINT import_source_links_space_erasure_fkey FOREIGN KEY (financial_space_id) REFERENCES public.financial_spaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.journal_entries
    ADD CONSTRAINT journal_entries_current_revision_fkey FOREIGN KEY (financial_space_id, id, current_revision_id) REFERENCES public.journal_entry_revisions(financial_space_id, journal_entry_id, id) DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE ONLY public.journal_entries
    ADD CONSTRAINT journal_entries_space_erasure_fkey FOREIGN KEY (financial_space_id) REFERENCES public.financial_spaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.journal_entries
    ADD CONSTRAINT journal_entries_user_account_fkey FOREIGN KEY (financial_space_id, opening_account_id, opening_account_visibility) REFERENCES public.accounts(financial_space_id, id, visibility) DEFERRABLE;

ALTER TABLE ONLY public.journal_entry_revisions
    ADD CONSTRAINT journal_entry_revisions_actor_membership_fkey FOREIGN KEY (financial_space_id, actor_id) REFERENCES public.financial_space_members(financial_space_id, user_id) DEFERRABLE;

ALTER TABLE ONLY public.journal_entry_revisions
    ADD CONSTRAINT journal_entry_revisions_correlation_fkey FOREIGN KEY (financial_space_id, correlation_id) REFERENCES public.mutation_results(financial_space_id, id) DEFERRABLE;

ALTER TABLE ONLY public.journal_entry_revisions
    ADD CONSTRAINT journal_entry_revisions_entry_fkey FOREIGN KEY (financial_space_id, journal_entry_id) REFERENCES public.journal_entries(financial_space_id, id) DEFERRABLE;

ALTER TABLE ONLY public.journal_entry_revisions
    ADD CONSTRAINT journal_entry_revisions_execution_destination_asset_fkey FOREIGN KEY (financial_space_id, execution_destination_asset_id) REFERENCES public.assets(financial_space_id, id) DEFERRABLE;

ALTER TABLE ONLY public.journal_entry_revisions
    ADD CONSTRAINT journal_entry_revisions_execution_source_asset_fkey FOREIGN KEY (financial_space_id, execution_source_asset_id) REFERENCES public.assets(financial_space_id, id) DEFERRABLE;

ALTER TABLE ONLY public.journal_entry_revisions
    ADD CONSTRAINT journal_entry_revisions_space_erasure_fkey FOREIGN KEY (financial_space_id) REFERENCES public.financial_spaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.journal_entry_revisions
    ADD CONSTRAINT journal_revision_category_fkey FOREIGN KEY (financial_space_id, transaction_category_id, category_direction) REFERENCES public.categories(financial_space_id, id, direction) DEFERRABLE;

ALTER TABLE ONLY public.journal_entry_revisions
    ADD CONSTRAINT journal_revision_destination_account_fkey FOREIGN KEY (financial_space_id, transfer_destination_account_id, user_account_visibility) REFERENCES public.accounts(financial_space_id, id, visibility) DEFERRABLE;

ALTER TABLE ONLY public.journal_revision_fields
    ADD CONSTRAINT journal_revision_fields_financial_space_id_field_id_option_fkey FOREIGN KEY (financial_space_id, field_id, option_id) REFERENCES public.transaction_field_options(financial_space_id, field_id, id) DEFERRABLE;

ALTER TABLE ONLY public.journal_revision_fields
    ADD CONSTRAINT journal_revision_fields_financial_space_id_revision_id_fkey FOREIGN KEY (financial_space_id, revision_id) REFERENCES public.journal_entry_revisions(financial_space_id, id) DEFERRABLE;

ALTER TABLE ONLY public.journal_revision_fields
    ADD CONSTRAINT journal_revision_fields_space_erasure_fkey FOREIGN KEY (financial_space_id) REFERENCES public.financial_spaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.journal_revision_items
    ADD CONSTRAINT journal_revision_items_financial_space_id_asset_id_fkey FOREIGN KEY (financial_space_id, asset_id) REFERENCES public.assets(financial_space_id, id) DEFERRABLE;

ALTER TABLE ONLY public.journal_revision_items
    ADD CONSTRAINT journal_revision_items_financial_space_id_category_id_fkey FOREIGN KEY (financial_space_id, category_id) REFERENCES public.categories(financial_space_id, id) DEFERRABLE;

ALTER TABLE ONLY public.journal_revision_items
    ADD CONSTRAINT journal_revision_items_financial_space_id_revision_id_fkey FOREIGN KEY (financial_space_id, revision_id) REFERENCES public.journal_entry_revisions(financial_space_id, id) DEFERRABLE;

ALTER TABLE ONLY public.journal_revision_items
    ADD CONSTRAINT journal_revision_items_space_erasure_fkey FOREIGN KEY (financial_space_id) REFERENCES public.financial_spaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.journal_entry_revisions
    ADD CONSTRAINT journal_revision_opening_account_fkey FOREIGN KEY (financial_space_id, opening_account_id, user_account_visibility) REFERENCES public.accounts(financial_space_id, id, visibility) DEFERRABLE;

ALTER TABLE ONLY public.journal_entry_revisions
    ADD CONSTRAINT journal_revision_participant_fkey FOREIGN KEY (financial_space_id, participant_id) REFERENCES public.household_people(financial_space_id, id) DEFERRABLE;

ALTER TABLE ONLY public.journal_entry_revisions
    ADD CONSTRAINT journal_revision_predecessor_fkey FOREIGN KEY (financial_space_id, journal_entry_id, previous_revision_id) REFERENCES public.journal_entry_revisions(financial_space_id, journal_entry_id, id) DEFERRABLE;

ALTER TABLE ONLY public.journal_entry_revisions
    ADD CONSTRAINT journal_revision_source_account_fkey FOREIGN KEY (financial_space_id, transfer_source_account_id, user_account_visibility) REFERENCES public.accounts(financial_space_id, id, visibility) DEFERRABLE;

ALTER TABLE ONLY public.journal_revision_tags
    ADD CONSTRAINT journal_revision_tags_financial_space_id_revision_id_fkey FOREIGN KEY (financial_space_id, revision_id) REFERENCES public.journal_entry_revisions(financial_space_id, id) DEFERRABLE;

ALTER TABLE ONLY public.journal_revision_tags
    ADD CONSTRAINT journal_revision_tags_financial_space_id_tag_id_fkey FOREIGN KEY (financial_space_id, tag_id) REFERENCES public.tags(financial_space_id, id) DEFERRABLE;

ALTER TABLE ONLY public.journal_revision_tags
    ADD CONSTRAINT journal_revision_tags_space_erasure_fkey FOREIGN KEY (financial_space_id) REFERENCES public.financial_spaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.ledger_account_day_totals
    ADD CONSTRAINT ledger_account_day_totals_financial_space_id_account_id_fkey FOREIGN KEY (financial_space_id, account_id) REFERENCES public.accounts(financial_space_id, id);

ALTER TABLE ONLY public.ledger_account_day_totals
    ADD CONSTRAINT ledger_account_day_totals_financial_space_id_asset_id_fkey FOREIGN KEY (financial_space_id, asset_id) REFERENCES public.assets(financial_space_id, id);

ALTER TABLE ONLY public.ledger_account_day_totals
    ADD CONSTRAINT ledger_account_day_totals_financial_space_id_fkey FOREIGN KEY (financial_space_id) REFERENCES public.financial_spaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.ledger_flow_day_totals
    ADD CONSTRAINT ledger_flow_day_totals_financial_space_id_account_id_fkey FOREIGN KEY (financial_space_id, account_id) REFERENCES public.accounts(financial_space_id, id);

ALTER TABLE ONLY public.ledger_flow_day_totals
    ADD CONSTRAINT ledger_flow_day_totals_financial_space_id_asset_id_fkey FOREIGN KEY (financial_space_id, asset_id) REFERENCES public.assets(financial_space_id, id);

ALTER TABLE ONLY public.ledger_flow_day_totals
    ADD CONSTRAINT ledger_flow_day_totals_financial_space_id_category_id_fkey FOREIGN KEY (financial_space_id, category_id) REFERENCES public.categories(financial_space_id, id);

ALTER TABLE ONLY public.ledger_flow_day_totals
    ADD CONSTRAINT ledger_flow_day_totals_financial_space_id_fkey FOREIGN KEY (financial_space_id) REFERENCES public.financial_spaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.ledger_read_state
    ADD CONSTRAINT ledger_read_state_financial_space_id_fkey FOREIGN KEY (financial_space_id) REFERENCES public.financial_spaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.ledger_versions
    ADD CONSTRAINT ledger_versions_space_erasure_fkey FOREIGN KEY (financial_space_id) REFERENCES public.financial_spaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.market_observations
    ADD CONSTRAINT market_observations_instrument_id_fkey FOREIGN KEY (instrument_id) REFERENCES public.market_instruments(id);

ALTER TABLE ONLY public.market_refresh_jobs
    ADD CONSTRAINT market_refresh_jobs_instrument_id_fkey FOREIGN KEY (instrument_id) REFERENCES public.market_instruments(id);

ALTER TABLE ONLY public.mcp_api_previews
    ADD CONSTRAINT mcp_api_preview_credential FOREIGN KEY (financial_space_id, credential_id) REFERENCES public.mcp_oauth_tokens(financial_space_id, id) ON DELETE CASCADE;

ALTER TABLE ONLY public.mcp_api_previews
    ADD CONSTRAINT mcp_api_previews_financial_space_id_connection_id_fkey FOREIGN KEY (financial_space_id, connection_id) REFERENCES public.ai_connections(financial_space_id, id) DEFERRABLE;

ALTER TABLE ONLY public.mcp_api_previews
    ADD CONSTRAINT mcp_api_previews_space_erasure_fkey FOREIGN KEY (financial_space_id) REFERENCES public.financial_spaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.mcp_oauth_codes
    ADD CONSTRAINT mcp_oauth_codes_client_id_fkey FOREIGN KEY (client_id) REFERENCES public.mcp_oauth_clients(id);

ALTER TABLE ONLY public.mcp_oauth_codes
    ADD CONSTRAINT mcp_oauth_codes_financial_space_id_connection_id_fkey FOREIGN KEY (financial_space_id, connection_id) REFERENCES public.ai_connections(financial_space_id, id) ON DELETE CASCADE;

ALTER TABLE ONLY public.mcp_oauth_tokens
    ADD CONSTRAINT mcp_oauth_tokens_client_id_fkey FOREIGN KEY (client_id) REFERENCES public.mcp_oauth_clients(id);

ALTER TABLE ONLY public.mcp_oauth_tokens
    ADD CONSTRAINT mcp_oauth_tokens_financial_space_id_connection_id_fkey FOREIGN KEY (financial_space_id, connection_id) REFERENCES public.ai_connections(financial_space_id, id) ON DELETE CASCADE;

ALTER TABLE ONLY public.mcp_transaction_previews
    ADD CONSTRAINT mcp_transaction_preview_credential FOREIGN KEY (financial_space_id, credential_id) REFERENCES public.mcp_oauth_tokens(financial_space_id, id) ON DELETE CASCADE;

ALTER TABLE ONLY public.mcp_transaction_previews
    ADD CONSTRAINT mcp_transaction_previews_financial_space_id_connection_id_fkey FOREIGN KEY (financial_space_id, connection_id) REFERENCES public.ai_connections(financial_space_id, id) DEFERRABLE;

ALTER TABLE ONLY public.mcp_transaction_previews
    ADD CONSTRAINT mcp_transaction_previews_space_erasure_fkey FOREIGN KEY (financial_space_id) REFERENCES public.financial_spaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.mutation_results
    ADD CONSTRAINT mutation_results_account_fkey FOREIGN KEY (financial_space_id, account_result_id) REFERENCES public.accounts(financial_space_id, id) DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE ONLY public.mutation_results
    ADD CONSTRAINT mutation_results_actor_membership_fkey FOREIGN KEY (financial_space_id, actor_id) REFERENCES public.financial_space_members(financial_space_id, user_id) DEFERRABLE;

ALTER TABLE ONLY public.mutation_results
    ADD CONSTRAINT mutation_results_asset_fkey FOREIGN KEY (financial_space_id, asset_result_id) REFERENCES public.assets(financial_space_id, id) DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE ONLY public.mutation_results
    ADD CONSTRAINT mutation_results_bank_authorization_fkey FOREIGN KEY (financial_space_id, bank_authorization_ref_id) REFERENCES public.bank_authorizations(financial_space_id, id) DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE ONLY public.mutation_results
    ADD CONSTRAINT mutation_results_bank_connection_fkey FOREIGN KEY (financial_space_id, bank_connection_ref_id) REFERENCES public.bank_connections(financial_space_id, id) DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE ONLY public.mutation_results
    ADD CONSTRAINT mutation_results_bank_credential_fkey FOREIGN KEY (financial_space_id, bank_credential_result_id) REFERENCES public.bank_provider_credentials(financial_space_id, id) DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE ONLY public.mutation_results
    ADD CONSTRAINT mutation_results_bank_history_fkey FOREIGN KEY (financial_space_id, bank_history_ref_id) REFERENCES public.bank_history_runs(financial_space_id, id) DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE ONLY public.mutation_results
    ADD CONSTRAINT mutation_results_budget_fkey FOREIGN KEY (financial_space_id, budget_result_id) REFERENCES public.budget_allocations(financial_space_id, id) DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE ONLY public.mutation_results
    ADD CONSTRAINT mutation_results_category_fkey FOREIGN KEY (financial_space_id, category_result_id) REFERENCES public.categories(financial_space_id, id) DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE ONLY public.mutation_results
    ADD CONSTRAINT mutation_results_crypto_connection_fkey FOREIGN KEY (financial_space_id, crypto_connection_result_id) REFERENCES public.crypto_connections(financial_space_id, id) DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE ONLY public.mutation_results
    ADD CONSTRAINT mutation_results_debt_fkey FOREIGN KEY (financial_space_id, debt_result_id) REFERENCES public.debts(financial_space_id, id) DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE ONLY public.mutation_results
    ADD CONSTRAINT mutation_results_financial_space_id_property_object_result_fkey FOREIGN KEY (financial_space_id, property_object_result_id) REFERENCES public.property_objects(financial_space_id, id) DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE ONLY public.mutation_results
    ADD CONSTRAINT mutation_results_import_fkey FOREIGN KEY (financial_space_id, import_result_id) REFERENCES public.import_results(financial_space_id, id) DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE ONLY public.mutation_results
    ADD CONSTRAINT mutation_results_journal_entry_fkey FOREIGN KEY (financial_space_id, journal_entry_result_id) REFERENCES public.journal_entries(financial_space_id, id) DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE ONLY public.mutation_results
    ADD CONSTRAINT mutation_results_observation_fkey FOREIGN KEY (financial_space_id, observation_result_id) REFERENCES public.price_observations(financial_space_id, id) DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE ONLY public.mutation_results
    ADD CONSTRAINT mutation_results_person_fkey FOREIGN KEY (financial_space_id, person_result_id) REFERENCES public.household_people(financial_space_id, id) DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE ONLY public.mutation_results
    ADD CONSTRAINT mutation_results_schedule_fkey FOREIGN KEY (financial_space_id, schedule_result_id) REFERENCES public.payment_schedules(financial_space_id, id) DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE ONLY public.mutation_results
    ADD CONSTRAINT mutation_results_service_fkey FOREIGN KEY (financial_space_id, service_result_id) REFERENCES public.financial_services(financial_space_id, id) DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE ONLY public.mutation_results
    ADD CONSTRAINT mutation_results_service_provider_fkey FOREIGN KEY (financial_space_id, service_provider_result_id) REFERENCES public.service_providers(financial_space_id, id) DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE ONLY public.mutation_results
    ADD CONSTRAINT mutation_results_space_erasure_fkey FOREIGN KEY (financial_space_id) REFERENCES public.financial_spaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.mutation_results
    ADD CONSTRAINT mutation_results_tag_fkey FOREIGN KEY (financial_space_id, tag_result_id) REFERENCES public.tags(financial_space_id, id) DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE ONLY public.mutation_results
    ADD CONSTRAINT mutation_results_transaction_field_fkey FOREIGN KEY (financial_space_id, transaction_field_result_id) REFERENCES public.transaction_fields(financial_space_id, id) DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE ONLY public.mutation_results
    ADD CONSTRAINT mutation_results_wallet_fkey FOREIGN KEY (financial_space_id, wallet_result_id) REFERENCES public.wallets(financial_space_id, id) DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE ONLY public.mutation_results
    ADD CONSTRAINT mutation_results_wallet_reference_fkey FOREIGN KEY (financial_space_id, wallet_reference_result_id) REFERENCES public.wallet_references(financial_space_id, id) DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE ONLY public.operator_access_audit
    ADD CONSTRAINT operator_access_audit_operator_user_id_fkey FOREIGN KEY (operator_user_id) REFERENCES public.users(id);

ALTER TABLE ONLY public.operator_access_audit
    ADD CONSTRAINT operator_access_audit_target_user_id_fkey FOREIGN KEY (target_user_id) REFERENCES public.users(id);

ALTER TABLE ONLY public.operator_read_audit
    ADD CONSTRAINT operator_read_audit_operator_user_id_fkey FOREIGN KEY (operator_user_id) REFERENCES public.users(id);

ALTER TABLE ONLY public.outbox_events
    ADD CONSTRAINT outbox_events_account_fkey FOREIGN KEY (financial_space_id, account_resource_id) REFERENCES public.accounts(financial_space_id, id) DEFERRABLE;

ALTER TABLE ONLY public.outbox_events
    ADD CONSTRAINT outbox_events_actor_membership_fkey FOREIGN KEY (financial_space_id, actor_id) REFERENCES public.financial_space_members(financial_space_id, user_id) DEFERRABLE;

ALTER TABLE ONLY public.outbox_events
    ADD CONSTRAINT outbox_events_asset_fkey FOREIGN KEY (financial_space_id, asset_resource_id) REFERENCES public.assets(financial_space_id, id) DEFERRABLE;

ALTER TABLE ONLY public.outbox_events
    ADD CONSTRAINT outbox_events_bank_authorization_fkey FOREIGN KEY (financial_space_id, bank_authorization_ref_id) REFERENCES public.bank_authorizations(financial_space_id, id) DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE ONLY public.outbox_events
    ADD CONSTRAINT outbox_events_bank_connection_fkey FOREIGN KEY (financial_space_id, bank_connection_ref_id) REFERENCES public.bank_connections(financial_space_id, id) DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE ONLY public.outbox_events
    ADD CONSTRAINT outbox_events_bank_credential_fkey FOREIGN KEY (financial_space_id, bank_credential_resource_id) REFERENCES public.bank_provider_credentials(financial_space_id, id) DEFERRABLE;

ALTER TABLE ONLY public.outbox_events
    ADD CONSTRAINT outbox_events_budget_fkey FOREIGN KEY (financial_space_id, budget_resource_id) REFERENCES public.budget_allocations(financial_space_id, id) DEFERRABLE;

ALTER TABLE ONLY public.outbox_events
    ADD CONSTRAINT outbox_events_category_fkey FOREIGN KEY (financial_space_id, category_resource_id) REFERENCES public.categories(financial_space_id, id) DEFERRABLE;

ALTER TABLE ONLY public.outbox_events
    ADD CONSTRAINT outbox_events_correlation_fkey FOREIGN KEY (financial_space_id, correlation_id) REFERENCES public.mutation_results(financial_space_id, id) DEFERRABLE;

ALTER TABLE ONLY public.outbox_events
    ADD CONSTRAINT outbox_events_crypto_connection_fkey FOREIGN KEY (financial_space_id, crypto_connection_resource_id) REFERENCES public.crypto_connections(financial_space_id, id) DEFERRABLE;

ALTER TABLE ONLY public.outbox_events
    ADD CONSTRAINT outbox_events_debt_fkey FOREIGN KEY (financial_space_id, debt_resource_id) REFERENCES public.debts(financial_space_id, id) DEFERRABLE;

ALTER TABLE ONLY public.outbox_events
    ADD CONSTRAINT outbox_events_financial_space_id_property_object_resource__fkey FOREIGN KEY (financial_space_id, property_object_resource_id) REFERENCES public.property_objects(financial_space_id, id) DEFERRABLE;

ALTER TABLE ONLY public.outbox_events
    ADD CONSTRAINT outbox_events_journal_entry_fkey FOREIGN KEY (financial_space_id, journal_entry_resource_id) REFERENCES public.journal_entries(financial_space_id, id) DEFERRABLE;

ALTER TABLE ONLY public.outbox_events
    ADD CONSTRAINT outbox_events_person_fkey FOREIGN KEY (financial_space_id, person_resource_id) REFERENCES public.household_people(financial_space_id, id) DEFERRABLE;

ALTER TABLE ONLY public.outbox_events
    ADD CONSTRAINT outbox_events_schedule_fkey FOREIGN KEY (financial_space_id, schedule_resource_id) REFERENCES public.payment_schedules(financial_space_id, id) DEFERRABLE;

ALTER TABLE ONLY public.outbox_events
    ADD CONSTRAINT outbox_events_service_fkey FOREIGN KEY (financial_space_id, service_resource_id) REFERENCES public.financial_services(financial_space_id, id) DEFERRABLE;

ALTER TABLE ONLY public.outbox_events
    ADD CONSTRAINT outbox_events_service_provider_fkey FOREIGN KEY (financial_space_id, service_provider_resource_id) REFERENCES public.service_providers(financial_space_id, id) DEFERRABLE;

ALTER TABLE ONLY public.outbox_events
    ADD CONSTRAINT outbox_events_space_erasure_fkey FOREIGN KEY (financial_space_id) REFERENCES public.financial_spaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.outbox_events
    ADD CONSTRAINT outbox_events_tag_fkey FOREIGN KEY (financial_space_id, tag_resource_id) REFERENCES public.tags(financial_space_id, id) DEFERRABLE;

ALTER TABLE ONLY public.outbox_events
    ADD CONSTRAINT outbox_events_transaction_field_fkey FOREIGN KEY (financial_space_id, transaction_field_resource_id) REFERENCES public.transaction_fields(financial_space_id, id) DEFERRABLE;

ALTER TABLE ONLY public.outbox_events
    ADD CONSTRAINT outbox_events_wallet_fkey FOREIGN KEY (financial_space_id, wallet_resource_id) REFERENCES public.wallets(financial_space_id, id) DEFERRABLE;

ALTER TABLE ONLY public.outbox_events
    ADD CONSTRAINT outbox_events_wallet_reference_fkey FOREIGN KEY (financial_space_id, wallet_reference_resource_id) REFERENCES public.wallet_references(financial_space_id, id) DEFERRABLE;

ALTER TABLE ONLY public.payer_billing_history
    ADD CONSTRAINT payer_billing_history_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id);

ALTER TABLE ONLY public.payment_occurrences
    ADD CONSTRAINT payment_occurrences_financial_space_id_journal_entry_id_fkey FOREIGN KEY (financial_space_id, journal_entry_id) REFERENCES public.journal_entries(financial_space_id, id) DEFERRABLE;

ALTER TABLE ONLY public.payment_occurrences
    ADD CONSTRAINT payment_occurrences_financial_space_id_schedule_id_fkey FOREIGN KEY (financial_space_id, schedule_id) REFERENCES public.payment_schedules(financial_space_id, id) DEFERRABLE;

ALTER TABLE ONLY public.payment_occurrences
    ADD CONSTRAINT payment_occurrences_space_erasure_fkey FOREIGN KEY (financial_space_id) REFERENCES public.financial_spaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.payment_schedules
    ADD CONSTRAINT payment_schedules_destination_account_fkey FOREIGN KEY (financial_space_id, destination_account_id) REFERENCES public.accounts(financial_space_id, id);

ALTER TABLE ONLY public.payment_schedules
    ADD CONSTRAINT payment_schedules_financial_space_id_account_id_fkey FOREIGN KEY (financial_space_id, account_id) REFERENCES public.accounts(financial_space_id, id) DEFERRABLE;

ALTER TABLE ONLY public.payment_schedules
    ADD CONSTRAINT payment_schedules_financial_space_id_actor_id_fkey FOREIGN KEY (financial_space_id, actor_id) REFERENCES public.financial_space_members(financial_space_id, user_id) DEFERRABLE;

ALTER TABLE ONLY public.payment_schedules
    ADD CONSTRAINT payment_schedules_financial_space_id_asset_id_fkey FOREIGN KEY (financial_space_id, asset_id) REFERENCES public.assets(financial_space_id, id) DEFERRABLE;

ALTER TABLE ONLY public.payment_schedules
    ADD CONSTRAINT payment_schedules_financial_space_id_category_id_fkey FOREIGN KEY (financial_space_id, category_id) REFERENCES public.categories(financial_space_id, id) DEFERRABLE;

ALTER TABLE ONLY public.payment_schedules
    ADD CONSTRAINT payment_schedules_space_erasure_fkey FOREIGN KEY (financial_space_id) REFERENCES public.financial_spaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.personal_access_tokens
    ADD CONSTRAINT personal_access_tokens_created_by_fkey FOREIGN KEY (financial_space_id, created_by) REFERENCES public.financial_space_members(financial_space_id, user_id) DEFERRABLE;

ALTER TABLE ONLY public.personal_access_tokens
    ADD CONSTRAINT personal_access_tokens_space_erasure_fkey FOREIGN KEY (financial_space_id) REFERENCES public.financial_spaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.postings
    ADD CONSTRAINT postings_account_asset_fkey FOREIGN KEY (financial_space_id, account_id, asset_id) REFERENCES public.accounts(financial_space_id, id, asset_id) DEFERRABLE;

ALTER TABLE ONLY public.postings
    ADD CONSTRAINT postings_reconciliation_user_account_fkey FOREIGN KEY (financial_space_id, account_id, reconciliation_account_visibility) REFERENCES public.accounts(financial_space_id, id, visibility) DEFERRABLE;

ALTER TABLE ONLY public.postings
    ADD CONSTRAINT postings_revision_fkey FOREIGN KEY (financial_space_id, journal_entry_id, revision_id) REFERENCES public.journal_entry_revisions(financial_space_id, journal_entry_id, id) DEFERRABLE;

ALTER TABLE ONLY public.postings
    ADD CONSTRAINT postings_space_erasure_fkey FOREIGN KEY (financial_space_id) REFERENCES public.financial_spaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.price_observations
    ADD CONSTRAINT price_observations_financial_space_id_base_asset_id_fkey FOREIGN KEY (financial_space_id, base_asset_id) REFERENCES public.assets(financial_space_id, id) DEFERRABLE;

ALTER TABLE ONLY public.price_observations
    ADD CONSTRAINT price_observations_financial_space_id_quote_asset_id_fkey FOREIGN KEY (financial_space_id, quote_asset_id) REFERENCES public.assets(financial_space_id, id) DEFERRABLE;

ALTER TABLE ONLY public.price_observations
    ADD CONSTRAINT price_observations_space_erasure_fkey FOREIGN KEY (financial_space_id) REFERENCES public.financial_spaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.property_objects
    ADD CONSTRAINT property_objects_financial_space_id_asset_id_fkey FOREIGN KEY (financial_space_id, asset_id) REFERENCES public.assets(financial_space_id, id) DEFERRABLE;

ALTER TABLE ONLY public.property_objects
    ADD CONSTRAINT property_objects_financial_space_id_fkey FOREIGN KEY (financial_space_id) REFERENCES public.financial_spaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.property_owners
    ADD CONSTRAINT property_owners_financial_space_id_fkey FOREIGN KEY (financial_space_id) REFERENCES public.financial_spaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.property_owners
    ADD CONSTRAINT property_owners_financial_space_id_object_id_fkey FOREIGN KEY (financial_space_id, object_id) REFERENCES public.property_objects(financial_space_id, id) ON DELETE CASCADE;

ALTER TABLE ONLY public.property_owners
    ADD CONSTRAINT property_owners_financial_space_id_person_id_fkey FOREIGN KEY (financial_space_id, person_id) REFERENCES public.household_people(financial_space_id, id) ON DELETE CASCADE;

ALTER TABLE ONLY public.property_valuations
    ADD CONSTRAINT property_valuations_financial_space_id_fkey FOREIGN KEY (financial_space_id) REFERENCES public.financial_spaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.property_valuations
    ADD CONSTRAINT property_valuations_financial_space_id_object_id_fkey FOREIGN KEY (financial_space_id, object_id) REFERENCES public.property_objects(financial_space_id, id) ON DELETE CASCADE;

ALTER TABLE ONLY public.rate_versions
    ADD CONSTRAINT rate_versions_space_erasure_fkey FOREIGN KEY (financial_space_id) REFERENCES public.financial_spaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.retail_receipt_links
    ADD CONSTRAINT retail_receipt_links_financial_space_id_journal_entry_id_fkey FOREIGN KEY (financial_space_id, journal_entry_id) REFERENCES public.journal_entries(financial_space_id, id) DEFERRABLE;

ALTER TABLE ONLY public.retail_receipt_links
    ADD CONSTRAINT retail_receipt_links_financial_space_id_journal_entry_id_r_fkey FOREIGN KEY (financial_space_id, journal_entry_id, revision_id) REFERENCES public.journal_entry_revisions(financial_space_id, journal_entry_id, id) DEFERRABLE;

ALTER TABLE ONLY public.retail_receipt_links
    ADD CONSTRAINT retail_receipt_links_space_erasure_fkey FOREIGN KEY (financial_space_id) REFERENCES public.financial_spaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.journal_entry_revisions
    ADD CONSTRAINT revision_fee_asset_owner FOREIGN KEY (financial_space_id, fee_asset_id) REFERENCES public.assets(financial_space_id, id) DEFERRABLE;

ALTER TABLE ONLY public.journal_entry_revisions
    ADD CONSTRAINT revision_fee_category_owner FOREIGN KEY (financial_space_id, fee_category_id, fee_category_direction) REFERENCES public.categories(financial_space_id, id, direction) DEFERRABLE;

ALTER TABLE ONLY public.server_integration_events
    ADD CONSTRAINT server_integration_events_actor_id_fkey FOREIGN KEY (actor_id) REFERENCES public.users(id);

ALTER TABLE ONLY public.service_providers
    ADD CONSTRAINT service_providers_space_erasure_fkey FOREIGN KEY (financial_space_id) REFERENCES public.financial_spaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.sessions
    ADD CONSTRAINT sessions_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.space_access_events
    ADD CONSTRAINT space_access_events_financial_space_id_actor_id_fkey FOREIGN KEY (financial_space_id, actor_id) REFERENCES public.financial_space_members(financial_space_id, user_id) DEFERRABLE;

ALTER TABLE ONLY public.space_access_events
    ADD CONSTRAINT space_access_events_financial_space_id_invitation_id_fkey FOREIGN KEY (financial_space_id, invitation_id) REFERENCES public.space_invitations(financial_space_id, id) DEFERRABLE;

ALTER TABLE ONLY public.space_access_events
    ADD CONSTRAINT space_access_events_space_erasure_fkey FOREIGN KEY (financial_space_id) REFERENCES public.financial_spaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.space_access_events
    ADD CONSTRAINT space_access_events_target_fkey FOREIGN KEY (financial_space_id, target_user_id) REFERENCES public.financial_space_members(financial_space_id, user_id) DEFERRABLE;

ALTER TABLE ONLY public.space_billing_events
    ADD CONSTRAINT space_billing_events_actor_id_fkey FOREIGN KEY (actor_id) REFERENCES public.users(id);

ALTER TABLE ONLY public.space_billing_events
    ADD CONSTRAINT space_billing_events_financial_space_id_fkey FOREIGN KEY (financial_space_id) REFERENCES public.space_billing(financial_space_id) ON DELETE CASCADE;

ALTER TABLE ONLY public.space_billing
    ADD CONSTRAINT space_billing_financial_space_id_fkey FOREIGN KEY (financial_space_id) REFERENCES public.financial_spaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.space_billing
    ADD CONSTRAINT space_billing_payer_id_fkey FOREIGN KEY (payer_id) REFERENCES public.users(id);

ALTER TABLE ONLY public.space_event_sequences
    ADD CONSTRAINT space_event_sequences_space_erasure_fkey FOREIGN KEY (financial_space_id) REFERENCES public.financial_spaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.space_invitations
    ADD CONSTRAINT space_invitations_financial_space_id_accepted_by_fkey FOREIGN KEY (financial_space_id, accepted_by) REFERENCES public.financial_space_members(financial_space_id, user_id) DEFERRABLE;

ALTER TABLE ONLY public.space_invitations
    ADD CONSTRAINT space_invitations_financial_space_id_created_by_fkey FOREIGN KEY (financial_space_id, created_by) REFERENCES public.financial_space_members(financial_space_id, user_id) DEFERRABLE;

ALTER TABLE ONLY public.space_invitations
    ADD CONSTRAINT space_invitations_space_erasure_fkey FOREIGN KEY (financial_space_id) REFERENCES public.financial_spaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.space_ownership_events
    ADD CONSTRAINT space_ownership_events_financial_space_id_actor_id_fkey FOREIGN KEY (financial_space_id, actor_id) REFERENCES public.financial_space_members(financial_space_id, user_id) DEFERRABLE;

ALTER TABLE ONLY public.space_ownership_events
    ADD CONSTRAINT space_ownership_events_financial_space_id_successor_id_fkey FOREIGN KEY (financial_space_id, successor_id) REFERENCES public.financial_space_members(financial_space_id, user_id) DEFERRABLE;

ALTER TABLE ONLY public.space_ownership_events
    ADD CONSTRAINT space_ownership_events_space_erasure_fkey FOREIGN KEY (financial_space_id) REFERENCES public.financial_spaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.space_plan_events
    ADD CONSTRAINT space_plan_events_actor_id_fkey FOREIGN KEY (actor_id) REFERENCES public.users(id);

ALTER TABLE ONLY public.space_plan_events
    ADD CONSTRAINT space_plan_events_financial_space_id_fkey FOREIGN KEY (financial_space_id) REFERENCES public.space_plans(financial_space_id) ON DELETE CASCADE;

ALTER TABLE ONLY public.space_plans
    ADD CONSTRAINT space_plans_financial_space_id_fkey FOREIGN KEY (financial_space_id) REFERENCES public.financial_spaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.tags
    ADD CONSTRAINT tags_space_erasure_fkey FOREIGN KEY (financial_space_id) REFERENCES public.financial_spaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.trading_accounts
    ADD CONSTRAINT trading_accounts_account_fkey FOREIGN KEY (financial_space_id, account_id, asset_id, account_visibility, account_system_purpose) REFERENCES public.accounts(financial_space_id, id, asset_id, visibility, system_purpose) DEFERRABLE;

ALTER TABLE ONLY public.trading_accounts
    ADD CONSTRAINT trading_accounts_asset_fkey FOREIGN KEY (financial_space_id, asset_id) REFERENCES public.assets(financial_space_id, id) DEFERRABLE;

ALTER TABLE ONLY public.trading_accounts
    ADD CONSTRAINT trading_accounts_space_erasure_fkey FOREIGN KEY (financial_space_id) REFERENCES public.financial_spaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.transaction_field_options
    ADD CONSTRAINT transaction_field_options_financial_space_id_field_id_fkey FOREIGN KEY (financial_space_id, field_id) REFERENCES public.transaction_fields(financial_space_id, id) DEFERRABLE;

ALTER TABLE ONLY public.transaction_field_options
    ADD CONSTRAINT transaction_field_options_space_erasure_fkey FOREIGN KEY (financial_space_id) REFERENCES public.financial_spaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.transaction_fields
    ADD CONSTRAINT transaction_fields_space_erasure_fkey FOREIGN KEY (financial_space_id) REFERENCES public.financial_spaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.user_plugin_events
    ADD CONSTRAINT user_plugin_events_user_id_plugin_id_fkey FOREIGN KEY (user_id, plugin_id) REFERENCES public.user_plugins(user_id, plugin_id);

ALTER TABLE ONLY public.user_plugins
    ADD CONSTRAINT user_plugins_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id);

ALTER TABLE ONLY public.user_preferences
    ADD CONSTRAINT user_preferences_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.wallet_owners
    ADD CONSTRAINT wallet_owners_financial_space_id_person_id_fkey FOREIGN KEY (financial_space_id, person_id) REFERENCES public.household_people(financial_space_id, id) DEFERRABLE;

ALTER TABLE ONLY public.wallet_owners
    ADD CONSTRAINT wallet_owners_financial_space_id_wallet_id_fkey FOREIGN KEY (financial_space_id, wallet_id) REFERENCES public.wallets(financial_space_id, id) DEFERRABLE;

ALTER TABLE ONLY public.wallet_owners
    ADD CONSTRAINT wallet_owners_space_erasure_fkey FOREIGN KEY (financial_space_id) REFERENCES public.financial_spaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.wallet_references
    ADD CONSTRAINT wallet_references_financial_space_id_wallet_id_fkey FOREIGN KEY (financial_space_id, wallet_id) REFERENCES public.wallets(financial_space_id, id) DEFERRABLE;

ALTER TABLE ONLY public.wallet_references
    ADD CONSTRAINT wallet_references_space_erasure_fkey FOREIGN KEY (financial_space_id) REFERENCES public.financial_spaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.wallets
    ADD CONSTRAINT wallets_financial_space_id_service_id_fkey FOREIGN KEY (financial_space_id, service_id) REFERENCES public.financial_services(financial_space_id, id) DEFERRABLE;

ALTER TABLE ONLY public.wallets
    ADD CONSTRAINT wallets_space_erasure_fkey FOREIGN KEY (financial_space_id) REFERENCES public.financial_spaces(id) ON DELETE CASCADE;

-- Row-level security

ALTER TABLE public.account_billing ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.account_billing_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.account_billing_mappings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.account_deletion_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.account_owners ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.account_plugin_grants ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.account_pro_grants ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ai_connection_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ai_connections ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.assets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.bank_account_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.bank_authorizations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.bank_balances ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.bank_connections ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.bank_history_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.bank_history_rows ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.bank_history_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.bank_import_identity_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.bank_provider_credentials ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.budget_allocations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.budget_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.category_backing_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.crypto_account_bindings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.crypto_assets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.crypto_connections ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.crypto_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.crypto_prices ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.crypto_review_decisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.crypto_review_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.crypto_sender_lookups ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.crypto_source_aliases ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.csv_import_identity_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.debts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.financial_services ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.financial_space_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.financial_spaces ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.household_people ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.import_candidates ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.import_draft_commands ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.import_drafts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.import_proposals ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.import_resource_mappings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.import_results ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.import_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.import_source_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.journal_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.journal_entry_revisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.journal_revision_fields ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.journal_revision_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.journal_revision_tags ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ledger_account_day_totals ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ledger_flow_day_totals ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ledger_read_state ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ledger_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mcp_api_previews ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mcp_oauth_codes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mcp_oauth_tokens ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mcp_transaction_previews ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mutation_results ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.outbox_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payer_billing_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payment_occurrences ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payment_schedules ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.personal_access_tokens ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.postings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.price_observations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.property_objects ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.property_owners ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.property_valuations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rate_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.retail_receipt_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.service_providers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.space_access_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.space_billing ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.space_billing_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.space_event_sequences ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.space_invitations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.space_ownership_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.space_plan_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.space_plans ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tags ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.trading_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.transaction_field_options ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.transaction_fields ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_plugin_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_plugins ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.wallet_owners ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.wallet_references ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.wallets ENABLE ROW LEVEL SECURITY;

-- Policies

CREATE POLICY account_billing_actor ON public.account_billing USING ((user_id = public.valtally_actor_context())) WITH CHECK ((user_id = public.valtally_actor_context()));

CREATE POLICY account_billing_events_actor ON public.account_billing_events USING ((user_id = public.valtally_actor_context())) WITH CHECK ((user_id = public.valtally_actor_context()));

CREATE POLICY account_billing_mappings_actor ON public.account_billing_mappings USING ((user_id = public.valtally_actor_context())) WITH CHECK ((user_id = public.valtally_actor_context()));

CREATE POLICY account_deletion_jobs_actor ON public.account_deletion_jobs USING ((user_id = public.valtally_actor_context())) WITH CHECK ((user_id = public.valtally_actor_context()));

CREATE POLICY account_owners_in_context ON public.account_owners USING ((financial_space_id = public.valtally_space_context())) WITH CHECK ((financial_space_id = public.valtally_space_context()));

CREATE POLICY account_plugin_grants_actor ON public.account_plugin_grants USING ((user_id = public.valtally_actor_context())) WITH CHECK ((user_id = public.valtally_actor_context()));

CREATE POLICY account_pro_grants_actor ON public.account_pro_grants USING ((user_id = public.valtally_actor_context())) WITH CHECK ((user_id = public.valtally_actor_context()));

CREATE POLICY accounts_in_context ON public.accounts USING ((financial_space_id = public.valtally_space_context())) WITH CHECK ((financial_space_id = public.valtally_space_context()));

CREATE POLICY ai_connection_events_context ON public.ai_connection_events USING ((financial_space_id = public.valtally_space_context())) WITH CHECK ((financial_space_id = public.valtally_space_context()));

CREATE POLICY ai_connections_context ON public.ai_connections USING (((financial_space_id = public.valtally_space_context()) OR (actor_id = public.valtally_actor_context()))) WITH CHECK (((financial_space_id = public.valtally_space_context()) AND ((actor_id = public.valtally_actor_context()) OR ((CURRENT_USER = 'valtally_migration'::name) AND (revoked_at IS NOT NULL)))));

CREATE POLICY assets_in_context ON public.assets USING ((financial_space_id = public.valtally_space_context())) WITH CHECK ((financial_space_id = public.valtally_space_context()));

CREATE POLICY audit_events_in_context ON public.audit_events USING ((financial_space_id = public.valtally_space_context())) WITH CHECK ((financial_space_id = public.valtally_space_context()));

CREATE POLICY bank_import_identity_keys_context ON public.bank_import_identity_keys USING (((financial_space_id = public.valtally_space_context()) AND ((owner_user_id = public.valtally_actor_context()) OR (CURRENT_USER = 'valtally_migration'::name)))) WITH CHECK (((financial_space_id = public.valtally_space_context()) AND (CURRENT_USER = 'valtally_migration'::name)));

CREATE POLICY bank_owner_context ON public.bank_account_links USING (((financial_space_id = public.valtally_space_context()) AND (owner_user_id = public.valtally_actor_context()))) WITH CHECK (((financial_space_id = public.valtally_space_context()) AND (owner_user_id = public.valtally_actor_context())));

CREATE POLICY bank_owner_context ON public.bank_authorizations USING (((financial_space_id = public.valtally_space_context()) AND (owner_user_id = public.valtally_actor_context()))) WITH CHECK (((financial_space_id = public.valtally_space_context()) AND (owner_user_id = public.valtally_actor_context())));

CREATE POLICY bank_owner_context ON public.bank_balances USING (((financial_space_id = public.valtally_space_context()) AND (owner_user_id = public.valtally_actor_context()))) WITH CHECK (((financial_space_id = public.valtally_space_context()) AND (owner_user_id = public.valtally_actor_context())));

CREATE POLICY bank_owner_context ON public.bank_connections USING (((financial_space_id = public.valtally_space_context()) AND (owner_user_id = public.valtally_actor_context()))) WITH CHECK (((financial_space_id = public.valtally_space_context()) AND (owner_user_id = public.valtally_actor_context())));

CREATE POLICY bank_owner_context ON public.bank_history_links USING (((financial_space_id = public.valtally_space_context()) AND (owner_user_id = public.valtally_actor_context()))) WITH CHECK (((financial_space_id = public.valtally_space_context()) AND (owner_user_id = public.valtally_actor_context())));

CREATE POLICY bank_owner_context ON public.bank_history_rows USING (((financial_space_id = public.valtally_space_context()) AND (owner_user_id = public.valtally_actor_context()))) WITH CHECK (((financial_space_id = public.valtally_space_context()) AND (owner_user_id = public.valtally_actor_context())));

CREATE POLICY bank_owner_context ON public.bank_history_runs USING (((financial_space_id = public.valtally_space_context()) AND (owner_user_id = public.valtally_actor_context()))) WITH CHECK (((financial_space_id = public.valtally_space_context()) AND (owner_user_id = public.valtally_actor_context())));

CREATE POLICY bank_owner_context ON public.bank_provider_credentials USING (((financial_space_id = public.valtally_space_context()) AND (owner_user_id = public.valtally_actor_context()))) WITH CHECK (((financial_space_id = public.valtally_space_context()) AND (owner_user_id = public.valtally_actor_context())));

CREATE POLICY budget_allocations_tenant ON public.budget_allocations USING ((financial_space_id = public.valtally_space_context())) WITH CHECK ((financial_space_id = public.valtally_space_context()));

CREATE POLICY budget_members_tenant ON public.budget_members USING ((financial_space_id = public.valtally_space_context())) WITH CHECK ((financial_space_id = public.valtally_space_context()));

CREATE POLICY categories_in_context ON public.categories USING ((financial_space_id = public.valtally_space_context())) WITH CHECK ((financial_space_id = public.valtally_space_context()));

CREATE POLICY category_backing_accounts_in_context ON public.category_backing_accounts USING ((financial_space_id = public.valtally_space_context())) WITH CHECK ((financial_space_id = public.valtally_space_context()));

CREATE POLICY crypto_alias_owner ON public.crypto_source_aliases USING (((financial_space_id = public.valtally_space_context()) AND (owner_user_id = public.valtally_actor_context()))) WITH CHECK (((financial_space_id = public.valtally_space_context()) AND (owner_user_id = public.valtally_actor_context())));

CREATE POLICY crypto_connections_owner ON public.crypto_connections USING (((financial_space_id = public.valtally_space_context()) AND (owner_user_id = public.valtally_actor_context()))) WITH CHECK (((financial_space_id = public.valtally_space_context()) AND (owner_user_id = public.valtally_actor_context())));

CREATE POLICY crypto_owner ON public.crypto_assets USING (((financial_space_id = public.valtally_space_context()) AND (owner_user_id = public.valtally_actor_context()))) WITH CHECK (((financial_space_id = public.valtally_space_context()) AND (owner_user_id = public.valtally_actor_context())));

CREATE POLICY crypto_owner ON public.crypto_history USING (((financial_space_id = public.valtally_space_context()) AND (owner_user_id = public.valtally_actor_context()))) WITH CHECK (((financial_space_id = public.valtally_space_context()) AND (owner_user_id = public.valtally_actor_context())));

CREATE POLICY crypto_owner ON public.crypto_prices USING (((financial_space_id = public.valtally_space_context()) AND (owner_user_id = public.valtally_actor_context()))) WITH CHECK (((financial_space_id = public.valtally_space_context()) AND (owner_user_id = public.valtally_actor_context())));

CREATE POLICY crypto_review_owner ON public.crypto_account_bindings USING (((financial_space_id = public.valtally_space_context()) AND (owner_user_id = public.valtally_actor_context()))) WITH CHECK (((financial_space_id = public.valtally_space_context()) AND (owner_user_id = public.valtally_actor_context())));

CREATE POLICY crypto_review_owner ON public.crypto_review_decisions USING (((financial_space_id = public.valtally_space_context()) AND (owner_user_id = public.valtally_actor_context()))) WITH CHECK (((financial_space_id = public.valtally_space_context()) AND (owner_user_id = public.valtally_actor_context())));

CREATE POLICY crypto_review_owner ON public.crypto_review_entries USING (((financial_space_id = public.valtally_space_context()) AND (owner_user_id = public.valtally_actor_context()))) WITH CHECK (((financial_space_id = public.valtally_space_context()) AND (owner_user_id = public.valtally_actor_context())));

CREATE POLICY crypto_sender_owner ON public.crypto_sender_lookups USING (((financial_space_id = public.valtally_space_context()) AND (owner_user_id = public.valtally_actor_context()))) WITH CHECK (((financial_space_id = public.valtally_space_context()) AND (owner_user_id = public.valtally_actor_context())));

CREATE POLICY csv_import_identity_keys_context ON public.csv_import_identity_keys USING (((financial_space_id = public.valtally_space_context()) AND ((CURRENT_USER = 'valtally_migration'::name) OR (EXISTS ( SELECT 1
   FROM public.financial_space_members m
  WHERE ((m.financial_space_id = csv_import_identity_keys.financial_space_id) AND (m.user_id = public.valtally_actor_context()) AND (m.departed_at IS NULL))))))) WITH CHECK (((financial_space_id = public.valtally_space_context()) AND (CURRENT_USER = 'valtally_migration'::name)));

CREATE POLICY debts_tenant ON public.debts USING ((financial_space_id = public.valtally_space_context())) WITH CHECK ((financial_space_id = public.valtally_space_context()));

CREATE POLICY financial_services_in_context ON public.financial_services USING ((financial_space_id = public.valtally_space_context())) WITH CHECK ((financial_space_id = public.valtally_space_context()));

CREATE POLICY financial_space_members_in_context ON public.financial_space_members USING ((((departed_at IS NULL) OR ((CURRENT_USER = 'valtally_migration'::name) AND ((financial_space_id = public.valtally_space_context()) OR (user_id = public.valtally_actor_context())))) AND ((financial_space_id = public.valtally_space_context()) OR (user_id = public.valtally_actor_context())))) WITH CHECK ((financial_space_id = public.valtally_space_context()));

CREATE POLICY financial_spaces_in_context ON public.financial_spaces USING ((id = public.valtally_space_context())) WITH CHECK ((id = public.valtally_space_context()));

CREATE POLICY household_people_in_context ON public.household_people USING ((financial_space_id = public.valtally_space_context())) WITH CHECK ((financial_space_id = public.valtally_space_context()));

CREATE POLICY import_candidates_in_context ON public.import_candidates USING ((financial_space_id = public.valtally_space_context())) WITH CHECK ((financial_space_id = public.valtally_space_context()));

CREATE POLICY import_draft_commands_in_context ON public.import_draft_commands USING ((financial_space_id = public.valtally_space_context())) WITH CHECK ((financial_space_id = public.valtally_space_context()));

CREATE POLICY import_drafts_in_context ON public.import_drafts USING ((financial_space_id = public.valtally_space_context())) WITH CHECK ((financial_space_id = public.valtally_space_context()));

CREATE POLICY import_proposals_in_context ON public.import_proposals USING ((financial_space_id = public.valtally_space_context())) WITH CHECK ((financial_space_id = public.valtally_space_context()));

CREATE POLICY import_resource_mappings_in_context ON public.import_resource_mappings USING ((financial_space_id = public.valtally_space_context())) WITH CHECK ((financial_space_id = public.valtally_space_context()));

CREATE POLICY import_results_in_context ON public.import_results USING ((financial_space_id = public.valtally_space_context())) WITH CHECK ((financial_space_id = public.valtally_space_context()));

CREATE POLICY import_sessions_in_context ON public.import_sessions USING ((financial_space_id = public.valtally_space_context())) WITH CHECK ((financial_space_id = public.valtally_space_context()));

CREATE POLICY import_source_links_in_context ON public.import_source_links USING ((financial_space_id = public.valtally_space_context())) WITH CHECK ((financial_space_id = public.valtally_space_context()));

CREATE POLICY journal_entries_in_context ON public.journal_entries USING ((financial_space_id = public.valtally_space_context())) WITH CHECK ((financial_space_id = public.valtally_space_context()));

CREATE POLICY journal_entry_revisions_in_context ON public.journal_entry_revisions USING ((financial_space_id = public.valtally_space_context())) WITH CHECK ((financial_space_id = public.valtally_space_context()));

CREATE POLICY journal_revision_fields_in_context ON public.journal_revision_fields USING ((financial_space_id = public.valtally_space_context())) WITH CHECK ((financial_space_id = public.valtally_space_context()));

CREATE POLICY journal_revision_items_in_context ON public.journal_revision_items USING ((financial_space_id = public.valtally_space_context())) WITH CHECK ((financial_space_id = public.valtally_space_context()));

CREATE POLICY journal_revision_tags_in_context ON public.journal_revision_tags USING ((financial_space_id = public.valtally_space_context())) WITH CHECK ((financial_space_id = public.valtally_space_context()));

CREATE POLICY ledger_account_day_totals_in_context ON public.ledger_account_day_totals USING ((financial_space_id = public.valtally_space_context())) WITH CHECK ((financial_space_id = public.valtally_space_context()));

CREATE POLICY ledger_dependency_read ON public.bank_account_links FOR SELECT TO valtally_migration USING (((CURRENT_USER = 'valtally_migration'::name) AND (financial_space_id = public.valtally_space_context())));

CREATE POLICY ledger_dependency_read ON public.bank_history_links FOR SELECT TO valtally_migration USING (((CURRENT_USER = 'valtally_migration'::name) AND (financial_space_id = public.valtally_space_context())));

CREATE POLICY ledger_dependency_read ON public.crypto_account_bindings FOR SELECT TO valtally_migration USING (((CURRENT_USER = 'valtally_migration'::name) AND (financial_space_id = public.valtally_space_context())));

CREATE POLICY ledger_flow_day_totals_in_context ON public.ledger_flow_day_totals USING ((financial_space_id = public.valtally_space_context())) WITH CHECK ((financial_space_id = public.valtally_space_context()));

CREATE POLICY ledger_read_state_in_context ON public.ledger_read_state USING ((financial_space_id = public.valtally_space_context())) WITH CHECK ((financial_space_id = public.valtally_space_context()));

CREATE POLICY ledger_versions_in_context ON public.ledger_versions USING ((financial_space_id = public.valtally_space_context())) WITH CHECK ((financial_space_id = public.valtally_space_context()));

CREATE POLICY mcp_api_previews_context ON public.mcp_api_previews USING ((financial_space_id = public.valtally_space_context())) WITH CHECK ((financial_space_id = public.valtally_space_context()));

CREATE POLICY mcp_oauth_codes_context ON public.mcp_oauth_codes USING ((financial_space_id = public.valtally_space_context())) WITH CHECK ((financial_space_id = public.valtally_space_context()));

CREATE POLICY mcp_oauth_tokens_context ON public.mcp_oauth_tokens USING ((financial_space_id = public.valtally_space_context())) WITH CHECK ((financial_space_id = public.valtally_space_context()));

CREATE POLICY mcp_transaction_previews_context ON public.mcp_transaction_previews USING ((financial_space_id = public.valtally_space_context())) WITH CHECK ((financial_space_id = public.valtally_space_context()));

CREATE POLICY mutation_results_in_context ON public.mutation_results USING ((financial_space_id = public.valtally_space_context())) WITH CHECK ((financial_space_id = public.valtally_space_context()));

CREATE POLICY outbox_events_in_context ON public.outbox_events USING ((financial_space_id = public.valtally_space_context())) WITH CHECK ((financial_space_id = public.valtally_space_context()));

CREATE POLICY own_plugin_events ON public.user_plugin_events USING ((user_id = public.valtally_actor_context())) WITH CHECK ((user_id = public.valtally_actor_context()));

CREATE POLICY own_plugin_preferences ON public.user_plugins USING ((user_id = public.valtally_actor_context())) WITH CHECK ((user_id = public.valtally_actor_context()));

CREATE POLICY payer_billing_history_actor ON public.payer_billing_history USING ((user_id = public.valtally_actor_context())) WITH CHECK ((user_id = public.valtally_actor_context()));

CREATE POLICY payment_occurrences_tenant ON public.payment_occurrences USING ((financial_space_id = public.valtally_space_context())) WITH CHECK ((financial_space_id = public.valtally_space_context()));

CREATE POLICY payment_schedules_tenant ON public.payment_schedules USING ((financial_space_id = public.valtally_space_context())) WITH CHECK ((financial_space_id = public.valtally_space_context()));

CREATE POLICY personal_access_tokens_in_context ON public.personal_access_tokens USING ((financial_space_id = public.valtally_space_context())) WITH CHECK ((financial_space_id = public.valtally_space_context()));

CREATE POLICY postings_in_context ON public.postings USING ((financial_space_id = public.valtally_space_context())) WITH CHECK ((financial_space_id = public.valtally_space_context()));

CREATE POLICY price_observations_tenant ON public.price_observations USING ((financial_space_id = public.valtally_space_context())) WITH CHECK ((financial_space_id = public.valtally_space_context()));

CREATE POLICY property_objects_in_context ON public.property_objects USING ((financial_space_id = public.valtally_space_context())) WITH CHECK ((financial_space_id = public.valtally_space_context()));

CREATE POLICY property_owners_in_context ON public.property_owners USING ((financial_space_id = public.valtally_space_context())) WITH CHECK ((financial_space_id = public.valtally_space_context()));

CREATE POLICY property_valuations_in_context ON public.property_valuations USING ((financial_space_id = public.valtally_space_context())) WITH CHECK ((financial_space_id = public.valtally_space_context()));

CREATE POLICY rate_versions_tenant ON public.rate_versions USING ((financial_space_id = public.valtally_space_context())) WITH CHECK ((financial_space_id = public.valtally_space_context()));

CREATE POLICY retail_space_context ON public.retail_receipt_links USING ((financial_space_id = public.valtally_space_context())) WITH CHECK ((financial_space_id = public.valtally_space_context()));

CREATE POLICY service_providers_in_context ON public.service_providers USING ((financial_space_id = public.valtally_space_context())) WITH CHECK ((financial_space_id = public.valtally_space_context()));

CREATE POLICY space_access_events_space ON public.space_access_events USING ((financial_space_id = public.valtally_space_context())) WITH CHECK ((financial_space_id = public.valtally_space_context()));

CREATE POLICY space_billing_context ON public.space_billing USING (((financial_space_id = public.valtally_space_context()) OR (payer_id = public.valtally_actor_context()))) WITH CHECK ((financial_space_id = public.valtally_space_context()));

CREATE POLICY space_billing_events_context ON public.space_billing_events USING ((financial_space_id = public.valtally_space_context())) WITH CHECK ((financial_space_id = public.valtally_space_context()));

CREATE POLICY space_event_sequences_in_context ON public.space_event_sequences USING ((financial_space_id = public.valtally_space_context())) WITH CHECK ((financial_space_id = public.valtally_space_context()));

CREATE POLICY space_invitations_recipient ON public.space_invitations FOR SELECT USING ((recipient_email = NULLIF(current_setting('valtally.invitee_email'::text, true), ''::text)));

CREATE POLICY space_invitations_space ON public.space_invitations USING ((financial_space_id = public.valtally_space_context())) WITH CHECK ((financial_space_id = public.valtally_space_context()));

CREATE POLICY space_ownership_events_space ON public.space_ownership_events USING ((financial_space_id = public.valtally_space_context())) WITH CHECK ((financial_space_id = public.valtally_space_context()));

CREATE POLICY space_plan_events_tenant ON public.space_plan_events USING ((financial_space_id = public.valtally_space_context())) WITH CHECK ((financial_space_id = public.valtally_space_context()));

CREATE POLICY space_plans_tenant ON public.space_plans USING ((financial_space_id = public.valtally_space_context())) WITH CHECK ((financial_space_id = public.valtally_space_context()));

CREATE POLICY tags_in_context ON public.tags USING ((financial_space_id = public.valtally_space_context())) WITH CHECK ((financial_space_id = public.valtally_space_context()));

CREATE POLICY trading_accounts_in_context ON public.trading_accounts USING ((financial_space_id = public.valtally_space_context())) WITH CHECK ((financial_space_id = public.valtally_space_context()));

CREATE POLICY transaction_field_options_in_context ON public.transaction_field_options USING ((financial_space_id = public.valtally_space_context())) WITH CHECK ((financial_space_id = public.valtally_space_context()));

CREATE POLICY transaction_fields_in_context ON public.transaction_fields USING ((financial_space_id = public.valtally_space_context())) WITH CHECK ((financial_space_id = public.valtally_space_context()));

CREATE POLICY wallet_owners_in_context ON public.wallet_owners USING ((financial_space_id = public.valtally_space_context())) WITH CHECK ((financial_space_id = public.valtally_space_context()));

CREATE POLICY wallet_references_in_context ON public.wallet_references USING ((financial_space_id = public.valtally_space_context())) WITH CHECK ((financial_space_id = public.valtally_space_context()));

CREATE POLICY wallets_in_context ON public.wallets USING ((financial_space_id = public.valtally_space_context())) WITH CHECK ((financial_space_id = public.valtally_space_context()));

-- Privileges

REVOKE ALL ON FUNCTION public.valtally_accept_space_invitation(actor uuid, session uuid, space uuid, invitation uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.valtally_accept_space_invitation(actor uuid, session uuid, space uuid, invitation uuid) TO valtally_runtime;
REVOKE ALL ON FUNCTION public.valtally_account_usage_reason(space uuid, account uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.valtally_account_usage_reason(space uuid, account uuid) TO valtally_runtime;
REVOKE ALL ON FUNCTION public.valtally_actor_context() FROM PUBLIC;
GRANT ALL ON FUNCTION public.valtally_actor_context() TO valtally_runtime;
REVOKE ALL ON FUNCTION public.valtally_archive_space_billing(space uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.valtally_archive_space_billing(space uuid) TO valtally_runtime;
REVOKE ALL ON FUNCTION public.valtally_check_category_parent() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.valtally_delete_account(actor uuid, session uuid, billing_supported boolean) FROM PUBLIC;
GRANT ALL ON FUNCTION public.valtally_delete_account(actor uuid, session uuid, billing_supported boolean) TO valtally_runtime;
REVOKE ALL ON FUNCTION public.valtally_erase_access_grants() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.valtally_guard_deleted_account() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.valtally_guard_pat_lifecycle() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.valtally_guard_referenced_account_structure() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.valtally_guard_referenced_asset_identity() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.valtally_guard_revision_append() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.valtally_guard_revision_fields() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.valtally_guard_stable_entry() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.valtally_ingestion_close_actor(actor uuid, space uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.valtally_lock_live_actor(actor uuid, exclusive boolean) FROM PUBLIC;
GRANT ALL ON FUNCTION public.valtally_lock_live_actor(actor uuid, exclusive boolean) TO valtally_runtime;
REVOKE ALL ON FUNCTION public.valtally_pat_scopes_valid(candidate text[]) FROM PUBLIC;
GRANT ALL ON FUNCTION public.valtally_pat_scopes_valid(candidate text[]) TO valtally_runtime;
REVOKE ALL ON FUNCTION public.valtally_redact_deleted_crypto_connection() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.valtally_reject_ledger_history_change() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.valtally_require_active_credential_member() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.valtally_require_available_account() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.valtally_require_live_actor() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.valtally_revoke_space_member(actor uuid, session uuid, space uuid, member uuid, expected_access uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.valtally_revoke_space_member(actor uuid, session uuid, space uuid, member uuid, expected_access uuid) TO valtally_runtime;
REVOKE ALL ON FUNCTION public.valtally_space_context() FROM PUBLIC;
GRANT ALL ON FUNCTION public.valtally_space_context() TO valtally_runtime;
REVOKE ALL ON FUNCTION public.valtally_space_erasure_cascade(space uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.valtally_space_erasure_cascade(space uuid) TO valtally_runtime;
REVOKE ALL ON FUNCTION public.valtally_transfer_space_owner(actor uuid, session uuid, space uuid, successor uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.valtally_transfer_space_owner(actor uuid, session uuid, space uuid, successor uuid) TO valtally_runtime;
REVOKE ALL ON FUNCTION public.valtally_validate_posted_revision() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.valtally_validate_posting_batch() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.valtally_validate_revision_chain() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.valtally_validate_revision_items() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.valtally_validate_transfer_fee() FROM PUBLIC;
GRANT SELECT,INSERT ON TABLE public.account_billing TO valtally_runtime;
GRANT UPDATE(customer_id) ON TABLE public.account_billing TO valtally_runtime;
GRANT UPDATE(checkout_attempt) ON TABLE public.account_billing TO valtally_runtime;
GRANT UPDATE(checkout_started_at) ON TABLE public.account_billing TO valtally_runtime;
GRANT UPDATE(checkout_id) ON TABLE public.account_billing TO valtally_runtime;
GRANT UPDATE(subscription_id) ON TABLE public.account_billing TO valtally_runtime;
GRANT UPDATE(status) ON TABLE public.account_billing TO valtally_runtime;
GRANT UPDATE(paid_until) ON TABLE public.account_billing TO valtally_runtime;
GRANT UPDATE(cancel_at_period_end) ON TABLE public.account_billing TO valtally_runtime;
GRANT UPDATE(updated_at) ON TABLE public.account_billing TO valtally_runtime;
GRANT UPDATE(checkout_locale) ON TABLE public.account_billing TO valtally_runtime;
GRANT SELECT,INSERT ON TABLE public.account_billing_events TO valtally_runtime;
GRANT SELECT,INSERT,UPDATE ON TABLE public.account_billing_mappings TO valtally_runtime;
GRANT SELECT ON TABLE public.account_deletion_jobs TO valtally_runtime;
GRANT UPDATE(issuer) ON TABLE public.account_deletion_jobs TO valtally_runtime;
GRANT UPDATE(subject) ON TABLE public.account_deletion_jobs TO valtally_runtime;
GRANT UPDATE(customer_id) ON TABLE public.account_deletion_jobs TO valtally_runtime;
GRANT UPDATE(completed_at) ON TABLE public.account_deletion_jobs TO valtally_runtime;
GRANT UPDATE(billing_customers) ON TABLE public.account_deletion_jobs TO valtally_runtime;
GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.account_owners TO valtally_runtime;
GRANT SELECT,INSERT ON TABLE public.account_plugin_grants TO valtally_runtime;
GRANT UPDATE(allowed) ON TABLE public.account_plugin_grants TO valtally_runtime;
GRANT UPDATE(version) ON TABLE public.account_plugin_grants TO valtally_runtime;
GRANT SELECT,INSERT ON TABLE public.account_pro_grants TO valtally_runtime;
GRANT UPDATE(enabled) ON TABLE public.account_pro_grants TO valtally_runtime;
GRANT UPDATE(version) ON TABLE public.account_pro_grants TO valtally_runtime;
GRANT UPDATE(expires_at) ON TABLE public.account_pro_grants TO valtally_runtime;
GRANT SELECT,INSERT ON TABLE public.accounts TO valtally_runtime;
GRANT UPDATE(name) ON TABLE public.accounts TO valtally_runtime;
GRANT UPDATE(asset_id) ON TABLE public.accounts TO valtally_runtime;
GRANT UPDATE(version) ON TABLE public.accounts TO valtally_runtime;
GRANT UPDATE(updated_at) ON TABLE public.accounts TO valtally_runtime;
GRANT UPDATE(archived_at) ON TABLE public.accounts TO valtally_runtime;
GRANT UPDATE(group_name) ON TABLE public.accounts TO valtally_runtime;
GRANT UPDATE(favorite) ON TABLE public.accounts TO valtally_runtime;
GRANT UPDATE(wallet_id) ON TABLE public.accounts TO valtally_runtime;
GRANT UPDATE(account_group) ON TABLE public.accounts TO valtally_runtime;
GRANT UPDATE(comment) ON TABLE public.accounts TO valtally_runtime;
GRANT UPDATE(deleted_at) ON TABLE public.accounts TO valtally_runtime;
GRANT UPDATE(service_id) ON TABLE public.accounts TO valtally_runtime;
GRANT INSERT ON TABLE public.ai_connection_events TO valtally_runtime;
GRANT SELECT,INSERT ON TABLE public.ai_connections TO valtally_runtime;
GRANT UPDATE(last_used_at) ON TABLE public.ai_connections TO valtally_runtime;
GRANT UPDATE(revoked_at) ON TABLE public.ai_connections TO valtally_runtime;
GRANT SELECT,INSERT ON TABLE public.assets TO valtally_runtime;
GRANT UPDATE(display_name) ON TABLE public.assets TO valtally_runtime;
GRANT UPDATE(short_designation) ON TABLE public.assets TO valtally_runtime;
GRANT UPDATE(presentation_version) ON TABLE public.assets TO valtally_runtime;
GRANT UPDATE(rate_source) ON TABLE public.assets TO valtally_runtime;
GRANT UPDATE(rate_version) ON TABLE public.assets TO valtally_runtime;
GRANT UPDATE(manual_quote_asset_id) ON TABLE public.assets TO valtally_runtime;
GRANT UPDATE(manual_rate_atoms) ON TABLE public.assets TO valtally_runtime;
GRANT UPDATE(manual_rate_scale) ON TABLE public.assets TO valtally_runtime;
GRANT UPDATE(manual_rate_at) ON TABLE public.assets TO valtally_runtime;
GRANT UPDATE(historical_max_age_seconds) ON TABLE public.assets TO valtally_runtime;
GRANT UPDATE(historical_policy_version) ON TABLE public.assets TO valtally_runtime;
GRANT INSERT ON TABLE public.audit_events TO valtally_runtime;
GRANT SELECT,INSERT ON TABLE public.bank_account_links TO valtally_runtime;
GRANT UPDATE(account_id) ON TABLE public.bank_account_links TO valtally_runtime;
GRANT UPDATE(sync_interval_hours) ON TABLE public.bank_account_links TO valtally_runtime;
GRANT UPDATE(settings_version) ON TABLE public.bank_account_links TO valtally_runtime;
GRANT UPDATE(next_sync_at) ON TABLE public.bank_account_links TO valtally_runtime;
GRANT UPDATE(last_synced_at) ON TABLE public.bank_account_links TO valtally_runtime;
GRANT UPDATE(sync_failed) ON TABLE public.bank_account_links TO valtally_runtime;
GRANT UPDATE(sync_run_id) ON TABLE public.bank_account_links TO valtally_runtime;
GRANT UPDATE(sync_history_from) ON TABLE public.bank_account_links TO valtally_runtime;
GRANT SELECT,INSERT ON TABLE public.bank_authorizations TO valtally_runtime;
GRANT UPDATE(connection_id) ON TABLE public.bank_authorizations TO valtally_runtime;
GRANT SELECT,INSERT,DELETE ON TABLE public.bank_balances TO valtally_runtime;
GRANT SELECT,INSERT ON TABLE public.bank_connections TO valtally_runtime;
GRANT UPDATE(balances_observed_at) ON TABLE public.bank_connections TO valtally_runtime;
GRANT SELECT,INSERT ON TABLE public.bank_history_links TO valtally_runtime;
GRANT SELECT,INSERT ON TABLE public.bank_history_rows TO valtally_runtime;
GRANT SELECT,INSERT ON TABLE public.bank_history_runs TO valtally_runtime;
GRANT UPDATE(page) ON TABLE public.bank_history_runs TO valtally_runtime;
GRANT UPDATE(row_count) ON TABLE public.bank_history_runs TO valtally_runtime;
GRANT UPDATE(state) ON TABLE public.bank_history_runs TO valtally_runtime;
GRANT UPDATE(cursor_envelope) ON TABLE public.bank_history_runs TO valtally_runtime;
GRANT UPDATE(cursor_hashes) ON TABLE public.bank_history_runs TO valtally_runtime;
GRANT UPDATE(earliest_date) ON TABLE public.bank_history_runs TO valtally_runtime;
GRANT UPDATE(latest_date) ON TABLE public.bank_history_runs TO valtally_runtime;
GRANT SELECT ON TABLE public.bank_import_identity_keys TO valtally_runtime;
GRANT SELECT,INSERT ON TABLE public.bank_provider_credentials TO valtally_runtime;
GRANT UPDATE(secret_envelope) ON TABLE public.bank_provider_credentials TO valtally_runtime;
GRANT UPDATE(revoked_at) ON TABLE public.bank_provider_credentials TO valtally_runtime;
GRANT SELECT,INSERT ON TABLE public.budget_allocations TO valtally_runtime;
GRANT UPDATE(limit_atoms) ON TABLE public.budget_allocations TO valtally_runtime;
GRANT UPDATE(version) ON TABLE public.budget_allocations TO valtally_runtime;
GRANT UPDATE(archived) ON TABLE public.budget_allocations TO valtally_runtime;
GRANT SELECT,INSERT ON TABLE public.budget_members TO valtally_runtime;
GRANT SELECT,INSERT ON TABLE public.categories TO valtally_runtime;
GRANT UPDATE(name) ON TABLE public.categories TO valtally_runtime;
GRANT UPDATE(version) ON TABLE public.categories TO valtally_runtime;
GRANT UPDATE(archived_at) ON TABLE public.categories TO valtally_runtime;
GRANT UPDATE(parent_id) ON TABLE public.categories TO valtally_runtime;
GRANT UPDATE(icon) ON TABLE public.categories TO valtally_runtime;
GRANT UPDATE(color) ON TABLE public.categories TO valtally_runtime;
GRANT UPDATE(sort_order) ON TABLE public.categories TO valtally_runtime;
GRANT UPDATE(template_code) ON TABLE public.categories TO valtally_runtime;
GRANT SELECT,INSERT ON TABLE public.category_backing_accounts TO valtally_runtime;
GRANT SELECT,INSERT ON TABLE public.crypto_account_bindings TO valtally_runtime;
GRANT SELECT,INSERT,DELETE ON TABLE public.crypto_assets TO valtally_runtime;
GRANT UPDATE(observation) ON TABLE public.crypto_assets TO valtally_runtime;
GRANT SELECT,INSERT ON TABLE public.crypto_connections TO valtally_runtime;
GRANT UPDATE(name) ON TABLE public.crypto_connections TO valtally_runtime;
GRANT UPDATE(chain) ON TABLE public.crypto_connections TO valtally_runtime;
GRANT UPDATE(address) ON TABLE public.crypto_connections TO valtally_runtime;
GRANT UPDATE(exchange) ON TABLE public.crypto_connections TO valtally_runtime;
GRANT UPDATE(account_identity) ON TABLE public.crypto_connections TO valtally_runtime;
GRANT UPDATE(snapshot) ON TABLE public.crypto_connections TO valtally_runtime;
GRANT UPDATE(synced_at) ON TABLE public.crypto_connections TO valtally_runtime;
GRANT UPDATE(next_sync_at) ON TABLE public.crypto_connections TO valtally_runtime;
GRANT UPDATE(sync_state) ON TABLE public.crypto_connections TO valtally_runtime;
GRANT UPDATE(lease_id) ON TABLE public.crypto_connections TO valtally_runtime;
GRANT UPDATE(lease_until) ON TABLE public.crypto_connections TO valtally_runtime;
GRANT UPDATE(last_error) ON TABLE public.crypto_connections TO valtally_runtime;
GRANT UPDATE(secret_envelope) ON TABLE public.crypto_connections TO valtally_runtime;
GRANT UPDATE(revoked_at) ON TABLE public.crypto_connections TO valtally_runtime;
GRANT UPDATE(sync_interval_hours) ON TABLE public.crypto_connections TO valtally_runtime;
GRANT UPDATE(review_version) ON TABLE public.crypto_connections TO valtally_runtime;
GRANT SELECT,INSERT,DELETE ON TABLE public.crypto_history TO valtally_runtime;
GRANT SELECT,INSERT,DELETE ON TABLE public.crypto_prices TO valtally_runtime;
GRANT UPDATE(observation) ON TABLE public.crypto_prices TO valtally_runtime;
GRANT SELECT,INSERT ON TABLE public.crypto_review_decisions TO valtally_runtime;
GRANT SELECT,INSERT ON TABLE public.crypto_review_entries TO valtally_runtime;
GRANT SELECT,INSERT ON TABLE public.crypto_sender_lookups TO valtally_runtime;
GRANT UPDATE(observation) ON TABLE public.crypto_sender_lookups TO valtally_runtime;
GRANT UPDATE(expires_at) ON TABLE public.crypto_sender_lookups TO valtally_runtime;
GRANT SELECT,INSERT ON TABLE public.crypto_source_aliases TO valtally_runtime;
GRANT SELECT ON TABLE public.csv_import_identity_keys TO valtally_runtime;
GRANT SELECT,INSERT ON TABLE public.debts TO valtally_runtime;
GRANT UPDATE(counterparty) ON TABLE public.debts TO valtally_runtime;
GRANT UPDATE(due_date) ON TABLE public.debts TO valtally_runtime;
GRANT UPDATE(note) ON TABLE public.debts TO valtally_runtime;
GRANT UPDATE(version) ON TABLE public.debts TO valtally_runtime;
GRANT UPDATE(deleted_at) ON TABLE public.debts TO valtally_runtime;
GRANT SELECT,INSERT,UPDATE ON TABLE public.financial_services TO valtally_runtime;
GRANT SELECT,INSERT ON TABLE public.financial_space_members TO valtally_runtime;
GRANT SELECT,INSERT,UPDATE ON TABLE public.financial_spaces TO valtally_runtime;
GRANT SELECT,INSERT,UPDATE ON TABLE public.household_people TO valtally_runtime;
GRANT SELECT,INSERT ON TABLE public.identity_audit_events TO valtally_runtime;
GRANT SELECT,INSERT,DELETE ON TABLE public.identity_logout_events TO valtally_runtime;
GRANT SELECT,INSERT,DELETE ON TABLE public.import_candidates TO valtally_runtime;
GRANT SELECT,INSERT,DELETE ON TABLE public.import_draft_commands TO valtally_runtime;
GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.import_drafts TO valtally_runtime;
GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.import_proposals TO valtally_runtime;
GRANT SELECT,INSERT ON TABLE public.import_resource_mappings TO valtally_runtime;
GRANT SELECT,INSERT ON TABLE public.import_results TO valtally_runtime;
GRANT SELECT,INSERT,DELETE ON TABLE public.import_sessions TO valtally_runtime;
GRANT SELECT,INSERT ON TABLE public.import_source_links TO valtally_runtime;
GRANT SELECT,INSERT ON TABLE public.journal_entries TO valtally_runtime;
GRANT UPDATE(current_revision_id) ON TABLE public.journal_entries TO valtally_runtime;
GRANT SELECT,INSERT ON TABLE public.journal_entry_revisions TO valtally_runtime;
GRANT SELECT,INSERT ON TABLE public.journal_revision_fields TO valtally_runtime;
GRANT SELECT,INSERT ON TABLE public.journal_revision_items TO valtally_runtime;
GRANT SELECT,INSERT ON TABLE public.journal_revision_tags TO valtally_runtime;
GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.ledger_account_day_totals TO valtally_runtime;
GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.ledger_flow_day_totals TO valtally_runtime;
GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.ledger_read_state TO valtally_runtime;
GRANT SELECT,INSERT ON TABLE public.ledger_versions TO valtally_runtime;
GRANT UPDATE(version) ON TABLE public.ledger_versions TO valtally_runtime;
GRANT UPDATE(updated_at) ON TABLE public.ledger_versions TO valtally_runtime;
GRANT UPDATE(configuration_version) ON TABLE public.ledger_versions TO valtally_runtime;
GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.login_throttle TO valtally_runtime;
GRANT SELECT,INSERT ON TABLE public.market_instruments TO valtally_runtime;
GRANT UPDATE(coin_id) ON TABLE public.market_instruments TO valtally_runtime;
GRANT SELECT,INSERT ON TABLE public.market_observations TO valtally_runtime;
GRANT SELECT,INSERT ON TABLE public.market_refresh_jobs TO valtally_runtime;
GRANT UPDATE(cursor_day) ON TABLE public.market_refresh_jobs TO valtally_runtime;
GRANT UPDATE(next_attempt_at) ON TABLE public.market_refresh_jobs TO valtally_runtime;
GRANT UPDATE(lease_token) ON TABLE public.market_refresh_jobs TO valtally_runtime;
GRANT UPDATE(lease_until) ON TABLE public.market_refresh_jobs TO valtally_runtime;
GRANT UPDATE(failed) ON TABLE public.market_refresh_jobs TO valtally_runtime;
GRANT SELECT,INSERT,DELETE ON TABLE public.mcp_api_previews TO valtally_runtime;
GRANT UPDATE(receipt) ON TABLE public.mcp_api_previews TO valtally_runtime;
GRANT UPDATE(next_offset) ON TABLE public.mcp_api_previews TO valtally_runtime;
GRANT UPDATE(last_offset) ON TABLE public.mcp_api_previews TO valtally_runtime;
GRANT UPDATE(completed_at) ON TABLE public.mcp_api_previews TO valtally_runtime;
GRANT SELECT,INSERT,DELETE ON TABLE public.mcp_oauth_clients TO valtally_runtime;
GRANT UPDATE(approved_at) ON TABLE public.mcp_oauth_clients TO valtally_runtime;
GRANT SELECT,INSERT,DELETE ON TABLE public.mcp_oauth_codes TO valtally_runtime;
GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.mcp_oauth_tokens TO valtally_runtime;
GRANT SELECT,INSERT,DELETE ON TABLE public.mcp_transaction_previews TO valtally_runtime;
GRANT UPDATE(completed_at) ON TABLE public.mcp_transaction_previews TO valtally_runtime;
GRANT SELECT,INSERT ON TABLE public.mutation_results TO valtally_runtime;
GRANT SELECT,INSERT ON TABLE public.operation_quota_policy TO valtally_runtime;
GRANT INSERT ON TABLE public.operator_access_audit TO valtally_runtime;
GRANT INSERT ON TABLE public.operator_read_audit TO valtally_runtime;
GRANT SELECT,INSERT,UPDATE ON TABLE public.operator_statistics TO valtally_runtime;
GRANT INSERT ON TABLE public.outbox_events TO valtally_runtime;
GRANT SELECT ON TABLE public.payer_billing_history TO valtally_runtime;
GRANT UPDATE(customer_id) ON TABLE public.payer_billing_history TO valtally_runtime;
GRANT SELECT,INSERT ON TABLE public.payment_occurrences TO valtally_runtime;
GRANT UPDATE(status) ON TABLE public.payment_occurrences TO valtally_runtime;
GRANT UPDATE(journal_entry_id) ON TABLE public.payment_occurrences TO valtally_runtime;
GRANT UPDATE(blocked_reason) ON TABLE public.payment_occurrences TO valtally_runtime;
GRANT UPDATE(blocked_until) ON TABLE public.payment_occurrences TO valtally_runtime;
GRANT SELECT,INSERT ON TABLE public.payment_schedules TO valtally_runtime;
GRANT UPDATE(mode) ON TABLE public.payment_schedules TO valtally_runtime;
GRANT UPDATE(next_index) ON TABLE public.payment_schedules TO valtally_runtime;
GRANT UPDATE(next_date) ON TABLE public.payment_schedules TO valtally_runtime;
GRANT UPDATE(archived) ON TABLE public.payment_schedules TO valtally_runtime;
GRANT UPDATE(version) ON TABLE public.payment_schedules TO valtally_runtime;
GRANT SELECT,INSERT ON TABLE public.personal_access_tokens TO valtally_runtime;
GRANT UPDATE(last_used_at) ON TABLE public.personal_access_tokens TO valtally_runtime;
GRANT UPDATE(revoked_at) ON TABLE public.personal_access_tokens TO valtally_runtime;
GRANT UPDATE(updated_at) ON TABLE public.personal_access_tokens TO valtally_runtime;
GRANT SELECT,INSERT ON TABLE public.plugin_access_policies TO valtally_runtime;
GRANT UPDATE(requires_pro) ON TABLE public.plugin_access_policies TO valtally_runtime;
GRANT UPDATE(restricted) ON TABLE public.plugin_access_policies TO valtally_runtime;
GRANT UPDATE(version) ON TABLE public.plugin_access_policies TO valtally_runtime;
GRANT SELECT,INSERT ON TABLE public.postings TO valtally_runtime;
GRANT SELECT,INSERT ON TABLE public.price_observations TO valtally_runtime;
GRANT SELECT,INSERT ON TABLE public.property_objects TO valtally_runtime;
GRANT UPDATE(version) ON TABLE public.property_objects TO valtally_runtime;
GRANT SELECT,INSERT,DELETE ON TABLE public.property_owners TO valtally_runtime;
GRANT SELECT,INSERT ON TABLE public.property_valuations TO valtally_runtime;
GRANT UPDATE(quantity) ON TABLE public.property_valuations TO valtally_runtime;
GRANT SELECT,INSERT ON TABLE public.rate_versions TO valtally_runtime;
GRANT UPDATE(version) ON TABLE public.rate_versions TO valtally_runtime;
GRANT UPDATE(updated_at) ON TABLE public.rate_versions TO valtally_runtime;
GRANT SELECT,INSERT ON TABLE public.retail_receipt_links TO valtally_runtime;
GRANT SELECT ON TABLE public.schema_migrations TO valtally_runtime;
GRANT INSERT ON TABLE public.server_integration_events TO valtally_runtime;
GRANT SELECT,INSERT ON TABLE public.server_integrations TO valtally_runtime;
GRANT UPDATE(mode) ON TABLE public.server_integrations TO valtally_runtime;
GRANT UPDATE(ciphertext) ON TABLE public.server_integrations TO valtally_runtime;
GRANT UPDATE(version) ON TABLE public.server_integrations TO valtally_runtime;
GRANT UPDATE(updated_at) ON TABLE public.server_integrations TO valtally_runtime;
GRANT SELECT,INSERT,UPDATE ON TABLE public.service_providers TO valtally_runtime;
GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.sessions TO valtally_runtime;
GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.setup_secrets TO valtally_runtime;
GRANT SELECT,INSERT ON TABLE public.space_access_events TO valtally_runtime;
GRANT SELECT,INSERT,UPDATE ON TABLE public.space_billing TO valtally_runtime;
GRANT UPDATE(checkout_locale) ON TABLE public.space_billing TO valtally_runtime;
GRANT SELECT,INSERT ON TABLE public.space_billing_events TO valtally_runtime;
GRANT SELECT,INSERT,UPDATE ON TABLE public.space_event_sequences TO valtally_runtime;
GRANT SELECT,INSERT ON TABLE public.space_invitations TO valtally_runtime;
GRANT UPDATE(revoked_at) ON TABLE public.space_invitations TO valtally_runtime;
GRANT UPDATE(accepted_by) ON TABLE public.space_invitations TO valtally_runtime;
GRANT UPDATE(accepted_at) ON TABLE public.space_invitations TO valtally_runtime;
GRANT UPDATE(last_sent_at) ON TABLE public.space_invitations TO valtally_runtime;
GRANT UPDATE(send_count) ON TABLE public.space_invitations TO valtally_runtime;
GRANT UPDATE(delivery) ON TABLE public.space_invitations TO valtally_runtime;
GRANT SELECT ON TABLE public.space_ownership_events TO valtally_runtime;
GRANT SELECT,INSERT ON TABLE public.space_plan_events TO valtally_runtime;
GRANT SELECT,INSERT ON TABLE public.space_plans TO valtally_runtime;
GRANT UPDATE(complimentary_pro) ON TABLE public.space_plans TO valtally_runtime;
GRANT UPDATE(complimentary_until) ON TABLE public.space_plans TO valtally_runtime;
GRANT UPDATE(version) ON TABLE public.space_plans TO valtally_runtime;
GRANT SELECT,INSERT ON TABLE public.tags TO valtally_runtime;
GRANT UPDATE(name) ON TABLE public.tags TO valtally_runtime;
GRANT UPDATE(archived_at) ON TABLE public.tags TO valtally_runtime;
GRANT UPDATE(version) ON TABLE public.tags TO valtally_runtime;
GRANT SELECT,INSERT ON TABLE public.trading_accounts TO valtally_runtime;
GRANT SELECT,INSERT,UPDATE ON TABLE public.transaction_field_options TO valtally_runtime;
GRANT SELECT,INSERT,UPDATE ON TABLE public.transaction_fields TO valtally_runtime;
GRANT SELECT,INSERT ON TABLE public.user_plugin_events TO valtally_runtime;
GRANT SELECT,INSERT,UPDATE ON TABLE public.user_plugins TO valtally_runtime;
GRANT SELECT,INSERT,UPDATE ON TABLE public.user_preferences TO valtally_runtime;
GRANT SELECT,INSERT ON TABLE public.users TO valtally_runtime;
GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.wallet_owners TO valtally_runtime;
GRANT SELECT,INSERT,UPDATE ON TABLE public.wallet_references TO valtally_runtime;
GRANT SELECT,INSERT,UPDATE ON TABLE public.wallets TO valtally_runtime;
