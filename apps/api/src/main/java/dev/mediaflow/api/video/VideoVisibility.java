package dev.mediaflow.api.video;

/** Public discovery always uses PUBLIC. Direct access binds the authenticated viewer twice. */
public final class VideoVisibility {
    public static final String PUBLIC = """
             AND EXISTS (SELECT 1 FROM accounts visibility_owner WHERE visibility_owner.id = v.owner_id
                         AND NOT visibility_owner.inactive AND NOT visibility_owner.private_account)
            """;
    public static final String VIEWER = """
             AND EXISTS (SELECT 1 FROM accounts visibility_owner WHERE visibility_owner.id = v.owner_id
                         AND NOT visibility_owner.inactive AND (v.owner_id = ?
                             OR EXISTS (SELECT 1 FROM account_follows f WHERE f.author_id = v.owner_id AND f.follower_id = ?)
                             OR NOT visibility_owner.private_account))
            """;

    private VideoVisibility() {}
}
