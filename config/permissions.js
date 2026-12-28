export const PERMISSIONS = {
    VIEW_ADS: "view_ads",
    CREATE_ADS: "create_ads",
    EDIT_ADS: "edit_ads",
    APPROVE_ADS: "approve_ads",
    REJECT_ADS: "reject_ads",
    SUSPEND_ADS: "suspend_ads",
    DELETE_ADS: "delete_ads",
    MANAGE_USERS: "manage_users",
    MANAGE_BANNERS: "manage_banners",
    MANAGE_CATEGORIES: "manage_categories",
    MANAGE_ATTRIBUTES: "manage_attributes",
    MANAGE_LOCATIONS: "manage_locations",
    VIEW_REPORTS: "view_reports",
    RESOLVE_REPORTS: "resolve_reports",
    ACCESS_ANALYTICS: "access_analytics",
    MANAGE_SETTINGS: "manage_settings",
    MANAGE_ADMINS: "manage_admins",
};

export const ALL_PERMISSIONS = Object.values(PERMISSIONS);

export const PERMISSION_METADATA = [
    { key: PERMISSIONS.VIEW_ADS, label: "View Advertisements", group: "Advertisements" },
    { key: PERMISSIONS.CREATE_ADS, label: "Create Advertisements", group: "Advertisements" },
    { key: PERMISSIONS.EDIT_ADS, label: "Edit Advertisements", group: "Advertisements" },
    { key: PERMISSIONS.APPROVE_ADS, label: "Approve & Publish Ads", group: "Moderation" },
    { key: PERMISSIONS.REJECT_ADS, label: "Reject & Request Corrections", group: "Moderation" },
    { key: PERMISSIONS.SUSPEND_ADS, label: "Suspend & Reactivate Ads", group: "Moderation" },
    { key: PERMISSIONS.DELETE_ADS, label: "Delete Advertisements", group: "Moderation" },
    { key: PERMISSIONS.MANAGE_USERS, label: "Manage Users & Advertisers", group: "Users & Trust" },
    { key: PERMISSIONS.VIEW_REPORTS, label: "View Ad Reports", group: "Users & Trust" },
    { key: PERMISSIONS.RESOLVE_REPORTS, label: "Resolve Ad Reports", group: "Users & Trust" },
    { key: PERMISSIONS.MANAGE_BANNERS, label: "Manage Promotional Banners", group: "Content & Catalog" },
    { key: PERMISSIONS.MANAGE_CATEGORIES, label: "Manage Categories", group: "Content & Catalog" },
    { key: PERMISSIONS.MANAGE_ATTRIBUTES, label: "Manage Dynamic Attributes", group: "Content & Catalog" },
    { key: PERMISSIONS.MANAGE_LOCATIONS, label: "Manage Map Areas & Locations", group: "Content & Catalog" },
    { key: PERMISSIONS.ACCESS_ANALYTICS, label: "Access Analytics & Map", group: "System" },
    { key: PERMISSIONS.MANAGE_SETTINGS, label: "Manage Settings & Inbox", group: "System" },
    { key: PERMISSIONS.MANAGE_ADMINS, label: "Manage Admin Staff & Permissions", group: "System" },
];

export const ADMIN_ROLES = [
    "SUPER_ADMIN",
    "ADMIN",
    "MODERATOR",
    "AD_MANAGER",
    "ADVERTISER",
];

export const ROLE_LABELS = {
    SUPER_ADMIN: "Super Admin",
    ADMIN: "Admin",
    MODERATOR: "Moderator",
    AD_MANAGER: "Advertisement Manager",
    ADVERTISER: "Business / Advertiser",
};

export const ROLE_DEFAULT_PERMISSIONS = {
    SUPER_ADMIN: [...ALL_PERMISSIONS],
    ADMIN: [
        PERMISSIONS.VIEW_ADS,
        PERMISSIONS.CREATE_ADS,
        PERMISSIONS.EDIT_ADS,
        PERMISSIONS.APPROVE_ADS,
        PERMISSIONS.REJECT_ADS,
        PERMISSIONS.SUSPEND_ADS,
        PERMISSIONS.DELETE_ADS,
        PERMISSIONS.MANAGE_USERS,
        PERMISSIONS.MANAGE_BANNERS,
        PERMISSIONS.MANAGE_CATEGORIES,
        PERMISSIONS.MANAGE_ATTRIBUTES,
        PERMISSIONS.MANAGE_LOCATIONS,
        PERMISSIONS.VIEW_REPORTS,
        PERMISSIONS.RESOLVE_REPORTS,
        PERMISSIONS.ACCESS_ANALYTICS,
        PERMISSIONS.MANAGE_SETTINGS,
    ],
    MODERATOR: [
        PERMISSIONS.VIEW_ADS,
        PERMISSIONS.APPROVE_ADS,
        PERMISSIONS.REJECT_ADS,
        PERMISSIONS.SUSPEND_ADS,
        PERMISSIONS.VIEW_REPORTS,
        PERMISSIONS.RESOLVE_REPORTS,
        PERMISSIONS.ACCESS_ANALYTICS,
    ],
    AD_MANAGER: [
        PERMISSIONS.VIEW_ADS,
        PERMISSIONS.CREATE_ADS,
        PERMISSIONS.EDIT_ADS,
        PERMISSIONS.APPROVE_ADS,
        PERMISSIONS.REJECT_ADS,
        PERMISSIONS.SUSPEND_ADS,
        PERMISSIONS.MANAGE_BANNERS,
        PERMISSIONS.MANAGE_CATEGORIES,
        PERMISSIONS.MANAGE_ATTRIBUTES,
        PERMISSIONS.MANAGE_LOCATIONS,
        PERMISSIONS.ACCESS_ANALYTICS,
    ],
    ADVERTISER: [
        PERMISSIONS.VIEW_ADS,
        PERMISSIONS.CREATE_ADS,
        PERMISSIONS.EDIT_ADS,
    ],
};

export const resolveAdminPermissions = (admin) => {
    if (!admin) return [];

    const role = String(admin.role || "").toUpperCase();
    if (role === "SUPER_ADMIN") {
        return [...ALL_PERMISSIONS];
    }

    if (admin.useCustomPermissions && Array.isArray(admin.permissions)) {
        return [...new Set(admin.permissions.filter((p) => ALL_PERMISSIONS.includes(p)))];
    }

    const base = ROLE_DEFAULT_PERMISSIONS[role] || [];
    const extra = Array.isArray(admin.permissions) ? admin.permissions : [];
    return [...new Set([...base, ...extra].filter((p) => ALL_PERMISSIONS.includes(p)))];
};

export const hasPermission = (admin, requiredPermission) => {
    if (!admin) return false;
    if (String(admin.role || "").toUpperCase() === "SUPER_ADMIN") return true;
    const perms = resolveAdminPermissions(admin);
    return perms.includes(requiredPermission);
};
