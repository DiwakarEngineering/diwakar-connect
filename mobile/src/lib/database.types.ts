// Types for the public schema, in the format produced by `supabase gen types`.
// Regenerate after changing migrations:  npm run db:types
// (Hand-maintained to match supabase/migrations until a project is linked.)

export type Json = string | number | boolean | null | { [key: string]: Json | undefined } | Json[];

type Timestamps = { created_at: string; updated_at: string };

export type Database = {
  __InternalSupabase: {
    PostgrestVersion: "12";
  };
  public: {
    Tables: {
      organization_settings: {
        Row: {
          id: boolean;
          organization_name: string;
          allowed_email_domains: string[];
          team_creation: Database["public"]["Enums"]["team_creation_policy"];
          directory_show_email: boolean;
          directory_show_phone: boolean;
          directory_show_work_location: boolean;
          message_edit_window_minutes: number | null;
          allow_message_delete: boolean;
          max_attachment_mb: number;
          calls_enabled: boolean;
          meeting_creation: Database["public"]["Enums"]["team_creation_policy"];
          allow_guest_meetings: boolean;
          recording_policy: "off" | "organizers" | "admins";
          updated_by: string | null;
        } & Timestamps;
        Insert: never;
        Update: {
          organization_name?: string;
          allowed_email_domains?: string[];
          team_creation?: Database["public"]["Enums"]["team_creation_policy"];
          directory_show_email?: boolean;
          directory_show_phone?: boolean;
          directory_show_work_location?: boolean;
          message_edit_window_minutes?: number | null;
          allow_message_delete?: boolean;
          max_attachment_mb?: number;
          calls_enabled?: boolean;
          meeting_creation?: Database["public"]["Enums"]["team_creation_policy"];
          allow_guest_meetings?: boolean;
          recording_policy?: "off" | "organizers" | "admins";
          updated_by?: string | null;
        };
        Relationships: [];
      };
      departments: {
        Row: { id: string; name: string; description: string | null } & Timestamps;
        Insert: { id?: string; name: string; description?: string | null };
        Update: { name?: string; description?: string | null };
        Relationships: [];
      };
      profiles: {
        Row: {
          id: string;
          display_name: string;
          avatar_path: string | null;
          title: string | null;
          department_id: string | null;
          availability: Database["public"]["Enums"]["availability"];
          status_message: string | null;
          employment_status: Database["public"]["Enums"]["employment_status"];
          last_seen_at: string | null;
        } & Timestamps;
        Insert: never;
        Update: {
          display_name?: string;
          avatar_path?: string | null;
          title?: string | null;
          department_id?: string | null;
          availability?: Database["public"]["Enums"]["availability"];
          status_message?: string | null;
          employment_status?: Database["public"]["Enums"]["employment_status"];
        };
        Relationships: [];
      };
      profile_details: {
        Row: {
          user_id: string;
          email: string;
          phone: string | null;
          work_location: string | null;
          updated_at: string;
        };
        Insert: never;
        Update: { phone?: string | null; work_location?: string | null };
        Relationships: [];
      };
      user_roles: {
        Row: {
          user_id: string;
          role: Database["public"]["Enums"]["app_role"];
          assigned_by: string | null;
          updated_at: string;
        };
        Insert: { user_id: string; role?: Database["public"]["Enums"]["app_role"]; assigned_by?: string | null };
        Update: { role?: Database["public"]["Enums"]["app_role"]; assigned_by?: string | null };
        Relationships: [];
      };
      notification_preferences: {
        Row: {
          user_id: string;
          mentions: boolean;
          replies: boolean;
          team_invites: boolean;
          calls: boolean;
          updated_at: string;
        };
        Insert: never;
        Update: { mentions?: boolean; replies?: boolean; team_invites?: boolean; calls?: boolean };
        Relationships: [];
      };
      teams: {
        Row: {
          id: string;
          name: string;
          description: string | null;
          visibility: Database["public"]["Enums"]["team_visibility"];
          created_by: string | null;
          archived_at: string | null;
        } & Timestamps;
        Insert: {
          id?: string;
          name: string;
          description?: string | null;
          visibility?: Database["public"]["Enums"]["team_visibility"];
          created_by: string;
        };
        Update: {
          name?: string;
          description?: string | null;
          visibility?: Database["public"]["Enums"]["team_visibility"];
          archived_at?: string | null;
        };
        Relationships: [];
      };
      team_members: {
        Row: {
          team_id: string;
          user_id: string;
          role: Database["public"]["Enums"]["team_member_role"];
          added_by: string | null;
          created_at: string;
        };
        Insert: { team_id: string; user_id: string; role?: Database["public"]["Enums"]["team_member_role"] };
        Update: { role?: Database["public"]["Enums"]["team_member_role"] };
        Relationships: [];
      };
      channels: {
        Row: {
          id: string;
          team_id: string;
          name: string;
          description: string | null;
          visibility: Database["public"]["Enums"]["channel_visibility"];
          is_general: boolean;
          created_by: string | null;
          archived_at: string | null;
        } & Timestamps;
        Insert: {
          id?: string;
          team_id: string;
          name: string;
          description?: string | null;
          visibility?: Database["public"]["Enums"]["channel_visibility"];
        };
        Update: {
          name?: string;
          description?: string | null;
          visibility?: Database["public"]["Enums"]["channel_visibility"];
          archived_at?: string | null;
        };
        Relationships: [];
      };
      channel_members: {
        Row: { channel_id: string; user_id: string; added_by: string | null; created_at: string };
        Insert: { channel_id: string; user_id: string };
        Update: never;
        Relationships: [];
      };
      conversations: {
        Row: {
          id: string;
          kind: Database["public"]["Enums"]["conversation_kind"];
          title: string | null;
          channel_id: string | null;
          direct_key: string | null;
          created_by: string | null;
          last_message_at: string | null;
        } & Timestamps;
        Insert: never;
        Update: { title?: string | null };
        Relationships: [];
      };
      conversation_members: {
        Row: {
          conversation_id: string;
          user_id: string;
          role: Database["public"]["Enums"]["conversation_member_role"];
          added_by: string | null;
          joined_at: string;
          left_at: string | null;
        };
        Insert: never;
        Update: never;
        Relationships: [];
      };
      conversation_user_state: {
        Row: {
          conversation_id: string;
          user_id: string;
          last_read_at: string | null;
          is_pinned: boolean;
          is_muted: boolean;
          is_favorite: boolean;
          last_delivered_at: string | null;
          cleared_at: string | null;
          /** Added by 20261123000100_chat_options.sql. */
          hidden_at?: string | null;
          marked_unread?: boolean;
          /** Added by 20261230000100_archive_chats.sql. */
          archived_at?: string | null;
          updated_at: string;
        };
        Insert: never;
        Update: never;
        Relationships: [];
      };
      messages: {
        Row: {
          id: string;
          conversation_id: string;
          sender_id: string | null;
          kind: Database["public"]["Enums"]["message_kind"];
          body: string;
          reply_to_id: string | null;
          mentions: string[];
          created_at: string;
          edited_at: string | null;
          deleted_at: string | null;
          deleted_by: string | null;
          pinned_at: string | null;
          pinned_by: string | null;
          forwarded_from_id: string | null;
          sticker: string | null;
          search: unknown;
        };
        Insert: {
          id?: string;
          conversation_id: string;
          sender_id: string;
          body: string;
          reply_to_id?: string | null;
          mentions?: string[];
          forwarded_from_id?: string | null;
          sticker?: string | null;
        };
        Update: { body?: string; mentions?: string[]; deleted_at?: string | null };
        Relationships: [];
      };
      message_reactions: {
        Row: { message_id: string; user_id: string; emoji: string; created_at: string };
        Insert: { message_id: string; user_id: string; emoji: string };
        Update: never;
        Relationships: [];
      };
      attachments: {
        Row: {
          id: string;
          message_id: string;
          conversation_id: string;
          uploader_id: string | null;
          object_path: string;
          file_name: string;
          mime_type: string;
          size_bytes: number;
          created_at: string;
        };
        Insert: {
          id?: string;
          message_id: string;
          conversation_id: string;
          uploader_id: string;
          object_path: string;
          file_name: string;
          mime_type: string;
          size_bytes: number;
        };
        Update: never;
        Relationships: [];
      };
      calls: {
        Row: {
          id: string;
          conversation_id: string;
          started_by: string | null;
          media: Database["public"]["Enums"]["call_media"];
          status: Database["public"]["Enums"]["call_status"];
          room_name: string;
          started_at: string;
          ended_at: string | null;
          ended_by: string | null;
        };
        Insert: {
          id?: string;
          conversation_id: string;
          started_by: string;
          media?: Database["public"]["Enums"]["call_media"];
          room_name: string;
        };
        Update: {
          status?: Database["public"]["Enums"]["call_status"];
          ended_at?: string | null;
          ended_by?: string | null;
        };
        Relationships: [];
      };
      call_participants: {
        Row: { id: string; call_id: string; user_id: string; joined_at: string; left_at: string | null };
        Insert: { id?: string; call_id: string; user_id: string };
        Update: { left_at?: string | null };
        Relationships: [];
      };
      call_invites: {
        Row: {
          call_id: string;
          user_id: string;
          status: Database["public"]["Enums"]["call_invite_status"];
          created_at: string;
          responded_at: string | null;
        };
        // Written only by the server (service role) and database functions; RLS blocks clients.
        Insert: {
          call_id: string;
          user_id: string;
          status?: Database["public"]["Enums"]["call_invite_status"];
          responded_at?: string | null;
        };
        Update: { status?: Database["public"]["Enums"]["call_invite_status"]; responded_at?: string | null };
        Relationships: [];
      };
      meetings: {
        Row: {
          id: string;
          conversation_id: string;
          channel_id: string | null;
          title: string;
          description: string | null;
          starts_at: string;
          ends_at: string;
          organizer_id: string | null;
          code: string;
          passcode: string;
          allow_guests: boolean;
          reminder_sent_at: string | null;
          cancelled_at: string | null;
        } & Timestamps;
        Insert: never;
        Update: never;
        Relationships: [];
      };
      meeting_invitees: {
        Row: {
          meeting_id: string;
          user_id: string;
          response: Database["public"]["Enums"]["meeting_response"];
          responded_at: string | null;
        };
        Insert: never;
        Update: never;
        Relationships: [];
      };
      meeting_lobby: {
        Row: {
          id: string;
          meeting_id: string;
          user_id: string | null;
          guest_name: string | null;
          secret_hash: string | null;
          status: Database["public"]["Enums"]["lobby_status"];
          created_at: string;
          decided_at: string | null;
          decided_by: string | null;
        };
        // Guests are added by the server (service role) only.
        Insert: { meeting_id: string; guest_name: string; secret_hash: string; status?: Database["public"]["Enums"]["lobby_status"] };
        Update: { status?: Database["public"]["Enums"]["lobby_status"] };
        Relationships: [];
      };
      approval_requests: {
        Row: {
          id: string;
          conversation_id: string;
          message_id: string | null;
          requester_id: string | null;
          kind: "general" | "bill" | "document";
          title: string;
          details: string | null;
          amount: number | null;
          tax_amount: number | null;
          currency: string;
          vendor: string | null;
          bill_number: string | null;
          bill_date: string | null;
          project: string | null;
          category: string | null;
          due_at: string | null;
          needs_approval: boolean;
          status: "pending" | "approved" | "rejected" | "changes_requested" | "cancelled" | "shared";
          decided_at: string | null;
          created_at: string;
          updated_at: string;
        };
        // Written only through create_approval_request / decide_approval / cancel_approval.
        Insert: never;
        Update: never;
        Relationships: [];
      };
      approval_approvers: {
        Row: {
          request_id: string;
          user_id: string;
          decision: "pending" | "approved" | "rejected" | "changes_requested";
          note: string | null;
          decided_at: string | null;
        };
        Insert: never;
        Update: never;
        Relationships: [];
      };
      message_cards: {
        Row: {
          message_id: string;
          conversation_id: string;
          webhook_id: string | null;
          source: string;
          payload: Json;
          card_key: string | null;
          created_at: string;
        };
        Insert: never;
        Update: never;
        Relationships: [];
      };
      call_history_hidden: {
        Row: { user_id: string; call_id: string; hidden_at: string };
        Insert: never;
        Update: never;
        Relationships: [];
      };
      polls: {
        Row: {
          id: string;
          conversation_id: string;
          message_id: string | null;
          creator_id: string | null;
          question: string;
          allow_multiple: boolean;
          anonymous: boolean;
          closes_at: string | null;
          closed_at: string | null;
          vote_count: number;
          created_at: string;
          updated_at: string;
        };
        Insert: never;
        Update: never;
        Relationships: [];
      };
      poll_options: {
        Row: { id: string; poll_id: string; position: number; label: string };
        Insert: never;
        Update: never;
        Relationships: [];
      };
      notifications: {
        Row: {
          id: string;
          user_id: string;
          kind: Database["public"]["Enums"]["notification_kind"];
          actor_id: string | null;
          conversation_id: string | null;
          message_id: string | null;
          team_id: string | null;
          call_id: string | null;
          meeting_id: string | null;
          title: string;
          body: string | null;
          read_at: string | null;
          created_at: string;
        };
        Insert: {
          user_id: string;
          kind: Database["public"]["Enums"]["notification_kind"];
          actor_id?: string | null;
          conversation_id?: string | null;
          call_id?: string | null;
          title: string;
          body?: string | null;
        };
        Update: { read_at?: string | null };
        Relationships: [];
      };
      audit_logs: {
        Row: {
          id: number;
          actor_id: string | null;
          action: string;
          target_type: string | null;
          target_id: string | null;
          metadata: Json;
          created_at: string;
        };
        Insert: {
          actor_id?: string | null;
          action: string;
          target_type?: string | null;
          target_id?: string | null;
          metadata?: Json;
        };
        Update: never;
        Relationships: [];
      };
    };
    Views: { [_ in never]: never };
    Functions: {
      is_admin: { Args: never; Returns: boolean };
      is_owner: { Args: never; Returns: boolean };
      can_create_teams: { Args: never; Returns: boolean };
      can_manage_team: { Args: { p_team: string }; Returns: boolean };
      can_access_conversation: { Args: { p_conversation: string }; Returns: boolean };
      can_post_to_conversation: { Args: { p_conversation: string }; Returns: boolean };
      // Service role only (execute is revoked from API roles).
      user_can_access_conversation: { Args: { p_conversation: string; p_user: string }; Returns: boolean };
      activate_my_account: { Args: never; Returns: Database["public"]["Enums"]["employment_status"] };
      touch_last_seen: { Args: never; Returns: undefined };
      get_or_create_direct_conversation: { Args: { p_other_user: string }; Returns: string };
      create_group_conversation: { Args: { p_member_ids: string[]; p_title?: string | null }; Returns: string };
      add_conversation_members: { Args: { p_conversation_id: string; p_member_ids: string[] }; Returns: number };
      remove_conversation_member: { Args: { p_conversation_id: string; p_user_id: string }; Returns: undefined };
      mark_conversation_read: { Args: { p_conversation_id: string }; Returns: undefined };
      mark_conversation_unread: { Args: { p_conversation_id: string }; Returns: undefined };
      hide_conversation: { Args: { p_conversation_id: string; p_hidden?: boolean }; Returns: undefined };
      archive_conversations: { Args: { p_conversation_ids: string[]; p_archived?: boolean }; Returns: undefined };
      delete_conversation_for_me: { Args: { p_conversation_id: string }; Returns: undefined };
      set_conversation_preferences: {
        Args: {
          p_conversation_id: string;
          p_is_pinned?: boolean | null;
          p_is_muted?: boolean | null;
          p_is_favorite?: boolean | null;
        };
        Returns: undefined;
      };
      clear_conversation_history: { Args: { p_conversation_id: string }; Returns: string };
      mark_all_notifications_read: { Args: never; Returns: number };
      create_meeting: {
        Args: {
          p_title: string;
          p_starts_at: string;
          p_ends_at: string;
          p_invitee_ids?: string[];
          p_description?: string | null;
          p_channel_id?: string | null;
          p_allow_guests?: boolean;
        };
        Returns: string;
      };
      update_meeting: {
        Args: {
          p_meeting_id: string;
          p_title: string;
          p_starts_at: string;
          p_ends_at: string;
          p_description?: string | null;
          p_allow_guests?: boolean;
          p_add_invitee_ids?: string[];
        };
        Returns: undefined;
      };
      cancel_meeting: { Args: { p_meeting_id: string }; Returns: undefined };
      can_manage_webhooks: { Args: { p_conversation_id: string }; Returns: boolean };
      create_incoming_webhook: { Args: { p_conversation_id: string; p_name: string }; Returns: { webhook_id: string; secret: string }[] };
      list_incoming_webhooks: {
        Args: { p_conversation_id: string };
        Returns: { id: string; name: string; created_by: string | null; created_at: string; last_used_at: string | null; post_count: number; revoked_at: string | null }[];
      };
      revoke_incoming_webhook: { Args: { p_webhook_id: string }; Returns: undefined };
      delete_app_message: { Args: { p_message_id: string }; Returns: undefined };
      post_incoming_webhook: { Args: { p_webhook_id: string; p_secret: string; p_body: string; p_card?: Json | null; p_key?: string | null }; Returns: string };
      /** Files from another app (20261231000100_webhook_files.sql). */
      webhook_file_target: {
        Args: { p_webhook_id: string; p_secret: string; p_key: string };
        Returns: { conversation_id: string; already_posted: boolean; message_id: string | null }[];
      };
      post_webhook_file: {
        Args: { p_webhook_id: string; p_secret: string; p_key: string; p_body: string; p_object_path: string; p_file_name: string; p_mime_type: string; p_size_bytes: number };
        Returns: { message_id: string | null; posted: boolean }[];
      };
      create_app_form: {
        Args: { p_conversation_id: string; p_name: string; p_description: string | null; p_endpoint_url: string };
        Returns: { form_id: string; secret: string }[];
      };
      list_app_forms: {
        Args: { p_conversation_id: string };
        Returns: { id: string; name: string; description: string | null; endpoint_url: string | null; created_at: string; last_used_at: string | null; submit_count: number }[];
      };
      revoke_app_form: { Args: { p_form_id: string }; Returns: undefined };
      app_form_target: {
        Args: { p_form_id: string; p_user_id: string };
        Returns: { conversation_id: string; form_name: string; endpoint_url: string; signing_secret: string; channel_name: string; team_name: string }[];
      };
      save_site_reading: { Args: { p_message_id: string; p_date: string; p_reading?: Json | null; p_insolation?: Json }; Returns: string[] };
      site_report_data: { Args: { p_date: string }; Returns: Json | null };
      post_site_report: { Args: { p_date: string; p_body: string; p_card: Json }; Returns: string | null };
      post_app_form_submission: {
        Args: { p_form_id: string; p_user_id: string; p_body: string; p_card?: Json | null; p_mention_emails?: string[]; p_answers?: Json | null };
        Returns: string;
      };
      /** Added by 20261214000100_form_entry_edits.sql (service role only). */
      update_app_form_submission: {
        Args: { p_message_id: string; p_user_id: string; p_body: string; p_card?: Json | null; p_mention_emails?: string[]; p_answers?: Json | null };
        Returns: string;
      };
      list_app_form_entries: {
        Args: { p_conversation_id: string };
        Returns: { message_id: string; form_id: string; edit_count: number; updated_at: string; updated_by: string | null }[];
      };
      get_app_form_entry: {
        Args: { p_message_id: string };
        Returns: { message_id: string; form_id: string; answers: Json; submitted_by: string | null; edit_count: number; updated_at: string; updated_by: string | null }[];
      };
      get_channel_attendance: { Args: { p_conversation_id: string; p_since?: string | null }; Returns: Json };
      get_attendance_settings: {
        Args: { p_conversation_id: string };
        Returns: {
          conversation_id: string;
          enabled: boolean;
          checkin_from: string;
          present_until: string;
          late_until: string;
          checkout_enabled: boolean;
          checkout_from: string;
          checkout_until: string;
          work_days: number[];
          holidays: string[];
          /** Added by 20261229000100_attendance_notices.sql. */
          office_start?: string;
          office_end?: string;
          short_minutes?: number;
          short_per_month?: number;
          half_day_at?: string;
          /** Added by 20261229000400_second_shift.sql. */
          shift2_start?: string;
          shift2_end?: string;
          updated_by: string | null;
          created_at: string;
          updated_at: string;
        }[];
      };
      save_attendance_settings: {
        Args: {
          p_conversation_id: string;
          p_enabled: boolean;
          p_checkin_from: string;
          p_present_until: string;
          p_late_until: string;
          p_checkout_enabled: boolean;
          p_checkout_from: string;
          p_checkout_until: string;
          p_work_days: number[];
          p_holidays: string[];
          p_office_start?: string;
          p_office_end?: string;
          p_short_minutes?: number;
          p_short_per_month?: number;
          p_half_day_at?: string;
        };
        Returns: undefined;
      };
      cancel_attendance_notice: { Args: { p_notice_id: string }; Returns: undefined };
      attendance_register: { Args: { p_conversation_id: string; p_from: string; p_to: string }; Returns: Json };
      get_attendance_rota: { Args: { p_conversation_id: string }; Returns: Json };
      save_attendance_rota: { Args: { p_conversation_id: string; p_start: string; p_end: string; p_people: Json }; Returns: undefined };
      correct_attendance: { Args: { p_conversation_id: string; p_user_id: string; p_day: string; p_status: string; p_note: string }; Returns: undefined };
      block_user: { Args: { p_user_id: string }; Returns: undefined };
      unblock_user: { Args: { p_user_id: string }; Returns: undefined };
      list_blocked_users: { Args: never; Returns: string[] };
      report_content: { Args: { p_reason: string; p_message_id?: string | null; p_user_id?: string | null; p_details?: string | null }; Returns: undefined };
      list_reports: {
        Args: { p_open_only?: boolean };
        Returns: {
          id: string;
          reason: "harassment" | "inappropriate" | "spam" | "other";
          details: string | null;
          created_at: string;
          reporter_name: string | null;
          reported_user_id: string | null;
          reported_name: string | null;
          message_id: string | null;
          message_text: string | null;
          message_files: number;
          message_at: string | null;
          message_deleted: boolean | null;
          place: string | null;
          status: "open" | "action_taken" | "dismissed";
          handled_by_name: string | null;
          handled_at: string | null;
          handled_note: string | null;
        }[];
      };
      resolve_report: { Args: { p_report_id: string; p_status: string; p_note?: string | null; p_remove_message?: boolean }; Returns: undefined };
      get_conversation_overview: { Args: { p_conversation: string }; Returns: Json };
      delete_call_history: { Args: { p_call_ids: string[] }; Returns: number };
      clear_call_history: { Args: never; Returns: number };
      create_poll: {
        Args: { p_message_id: string; p_question: string; p_options: string[]; p_allow_multiple?: boolean; p_anonymous?: boolean; p_closes_at?: string | null };
        Returns: string;
      };
      vote_poll: { Args: { p_poll_id: string; p_option_ids: string[] }; Returns: undefined };
      close_poll: { Args: { p_poll_id: string }; Returns: undefined };
      poll_results: {
        Args: { p_poll_ids: string[] };
        Returns: { poll_id: string; option_id: string; votes: number; mine: boolean; voter_ids: string[] | null }[];
      };

      create_approval_request: {
        Args: {
          p_message_id: string;
          p_kind: "general" | "bill" | "document";
          p_title: string;
          p_approver_ids?: string[];
          p_details?: string | null;
          p_amount?: number | null;
          p_tax_amount?: number | null;
          p_vendor?: string | null;
          p_bill_number?: string | null;
          p_bill_date?: string | null;
          p_project?: string | null;
          p_category?: string | null;
          p_due_at?: string | null;
        };
        Returns: string;
      };
      decide_approval: { Args: { p_request_id: string; p_decision: "approved" | "rejected" | "changes_requested"; p_note?: string | null }; Returns: string };
      cancel_approval: { Args: { p_request_id: string }; Returns: undefined };
      list_my_approvals: {
        Args: { p_scope?: "waiting" | "sent" | "bills" | "all"; p_limit?: number };
        Returns: {
          id: string;
          conversation_id: string;
          message_id: string | null;
          requester_id: string | null;
          kind: "general" | "bill" | "document";
          title: string;
          details: string | null;
          amount: number | null;
          tax_amount: number | null;
          vendor: string | null;
          bill_number: string | null;
          bill_date: string | null;
          project: string | null;
          category: string | null;
          due_at: string | null;
          status: "pending" | "approved" | "rejected" | "changes_requested" | "cancelled" | "shared";
          created_at: string;
          decided_at: string | null;
          my_decision: "pending" | "approved" | "rejected" | "changes_requested" | null;
          approver_ids: string[];
        }[];
      };

      respond_to_meeting: { Args: { p_meeting_id: string; p_response: "accepted" | "tentative" | "declined" }; Returns: undefined };
      can_schedule_meetings: { Args: never; Returns: boolean };
      can_manage_meeting: { Args: { p_meeting: string }; Returns: boolean };
      list_my_meetings: {
        Args: { p_from: string; p_to: string };
        Returns: {
          meeting_id: string;
          conversation_id: string;
          channel_id: string | null;
          title: string;
          description: string | null;
          starts_at: string;
          ends_at: string;
          organizer_id: string | null;
          code: string;
          allow_guests: boolean;
          cancelled_at: string | null;
          my_response: Database["public"]["Enums"]["meeting_response"] | null;
          invitee_count: number;
          live: boolean;
        }[];
      };
      meeting_by_code: {
        Args: { p_code: string };
        Returns: {
          meeting_id: string;
          title: string;
          starts_at: string;
          ends_at: string;
          organizer_id: string | null;
          conversation_id: string | null;
          is_member: boolean;
          cancelled: boolean;
        }[];
      };
      request_meeting_access: { Args: { p_code: string; p_passcode: string }; Returns: string | null };
      decide_lobby: { Args: { p_lobby_id: string; p_admit: boolean }; Returns: Database["public"]["Enums"]["lobby_status"] };
      meeting_attendance: {
        Args: { p_meeting_id: string };
        Returns: { user_id: string | null; guest_name: string | null; first_joined: string | null; last_left: string | null; minutes: number | null }[];
      };
      respond_to_call: {
        Args: { p_call_id: string; p_response: "declined" | "missed" };
        Returns: Database["public"]["Enums"]["call_invite_status"] | null;
      };
      pin_message: { Args: { p_message_id: string; p_pinned: boolean }; Returns: undefined };
      mark_conversations_delivered: { Args: never; Returns: undefined };
      find_group_conversation: { Args: { p_member_ids: string[] }; Returns: string | null };
      get_message_receipts: {
        Args: { p_conversation_id: string };
        Returns: { user_id: string; last_read_at: string | null; last_delivered_at: string | null }[];
      };
      get_read_receipts: {
        Args: { p_conversation_id: string };
        Returns: { user_id: string; last_read_at: string }[];
      };
      list_my_conversations: {
        Args: { p_unread_only?: boolean; p_search?: string | null; p_limit?: number };
        Returns: {
          conversation_id: string;
          kind: Database["public"]["Enums"]["conversation_kind"];
          title: string;
          other_user_id: string | null;
          member_count: number;
          last_message_at: string;
          last_message_preview: string | null;
          last_message_kind: Database["public"]["Enums"]["message_kind"] | null;
          last_sender_id: string | null;
          unread_count: number;
          is_pinned: boolean;
          is_muted: boolean;
          is_favorite: boolean;
          team_id: string | null;
          team_name: string | null;
          channel_id: string | null;
          /** Added by 20261123000100_chat_options.sql (absent before it is applied). */
          is_marked_unread?: boolean;
          /** Archived in my own list. Missing before 20261230000100_archive_chats.sql. */
          is_archived?: boolean;
        }[];
      };
      list_teams: {
        Args: never;
        Returns: {
          team_id: string;
          name: string;
          description: string | null;
          visibility: Database["public"]["Enums"]["team_visibility"];
          archived_at: string | null;
          member_count: number;
          is_member: boolean;
          my_role: Database["public"]["Enums"]["team_member_role"] | null;
          can_manage: boolean;
          created_at: string;
        }[];
      };
      list_my_channels: {
        Args: never;
        Returns: {
          team_id: string;
          team_name: string;
          team_archived: boolean;
          channel_id: string;
          channel_name: string;
          channel_description: string | null;
          channel_visibility: Database["public"]["Enums"]["channel_visibility"];
          is_general: boolean;
          channel_archived: boolean;
          conversation_id: string;
          last_message_at: string | null;
          unread_count: number;
        }[];
      };
      search_directory: {
        Args: { p_query?: string | null; p_department_id?: string | null; p_limit?: number; p_offset?: number };
        Returns: {
          id: string;
          display_name: string;
          avatar_path: string | null;
          title: string | null;
          department_id: string | null;
          department_name: string | null;
          availability: Database["public"]["Enums"]["availability"];
          status_message: string | null;
          employment_status: Database["public"]["Enums"]["employment_status"];
          role: Database["public"]["Enums"]["app_role"] | null;
          email: string | null;
          phone: string | null;
          work_location: string | null;
          last_seen_at: string | null;
          total_count: number;
        }[];
      };
      admin_list_users: {
        Args: {
          p_query?: string | null;
          p_status?: Database["public"]["Enums"]["employment_status"] | null;
          p_role?: Database["public"]["Enums"]["app_role"] | null;
          p_department_id?: string | null;
          p_limit?: number;
          p_offset?: number;
        };
        Returns: {
          id: string;
          display_name: string;
          avatar_path: string | null;
          title: string | null;
          department_id: string | null;
          department_name: string | null;
          employment_status: Database["public"]["Enums"]["employment_status"];
          role: Database["public"]["Enums"]["app_role"] | null;
          email: string | null;
          last_seen_at: string | null;
          last_sign_in_at: string | null;
          created_at: string;
          total_count: number;
        }[];
      };
      admin_usage_summary: {
        Args: never;
        Returns: {
          total_users: number;
          active_users: number;
          invited_users: number;
          suspended_users: number;
          deactivated_users: number;
          teams: number;
          channels: number;
          messages_7d: number;
          active_senders_7d: number;
          calls_7d: number;
          call_minutes_7d: number;
        }[];
      };
    };
    Enums: {
      app_role: "owner" | "admin" | "manager" | "employee";
      employment_status: "invited" | "active" | "suspended" | "deactivated";
      availability: "available" | "busy" | "do_not_disturb" | "away" | "offline";
      conversation_kind: "direct" | "group" | "channel";
      team_visibility: "public" | "private";
      channel_visibility: "standard" | "private";
      team_member_role: "owner" | "member";
      conversation_member_role: "owner" | "member";
      notification_kind: "mention" | "reply" | "team_invite" | "call" | "system";
      call_status: "active" | "ended";
      call_media: "audio" | "video";
      call_invite_status: "ringing" | "accepted" | "declined" | "missed";
      meeting_response: "pending" | "accepted" | "tentative" | "declined";
      lobby_status: "waiting" | "admitted" | "rejected" | "left";
      team_creation_policy: "admins" | "managers" | "everyone";
      message_kind: "user" | "system";
    };
    CompositeTypes: { [_ in never]: never };
  };
};

type PublicSchema = Database["public"];

export type Tables<T extends keyof PublicSchema["Tables"]> = PublicSchema["Tables"][T]["Row"];
export type TablesInsert<T extends keyof PublicSchema["Tables"]> = PublicSchema["Tables"][T]["Insert"];
export type TablesUpdate<T extends keyof PublicSchema["Tables"]> = PublicSchema["Tables"][T]["Update"];
export type Enums<T extends keyof PublicSchema["Enums"]> = PublicSchema["Enums"][T];
export type RpcReturn<T extends keyof PublicSchema["Functions"]> = PublicSchema["Functions"][T]["Returns"];
export type RpcRow<T extends keyof PublicSchema["Functions"]> =
  PublicSchema["Functions"][T]["Returns"] extends (infer R)[] ? R : never;
