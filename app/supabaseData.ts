import { AuthSession, getSupabaseConfig, refreshAuthSession } from "./auth";

export type CategoryOption = { id: string; name: string };

export type SocialPost = {
  id: string;
  postType: string;
  title: string;
  caption: string;
  imageUrl: string;
  websiteUrl: string;
  facebookStatus: string;
  instagramStatus: string;
  facebookError: string;
  instagramError: string;
  createdAt: string;
  publishedAt: string;
};

export type EquipmentResource = {
  id: string; brand: string; model: string; title: string; resourceType: string;
  description: string; fileUrl: string; externalUrl: string; mimeType: string; createdAt: string;
};

function mapEquipmentResource(row: Record<string, unknown>): EquipmentResource {
  return { id: String(row.id ?? ""), brand: String(row.brand ?? ""), model: String(row.model ?? ""), title: String(row.title ?? ""), resourceType: String(row.resource_type ?? "other"), description: String(row.description ?? ""), fileUrl: String(row.file_url ?? ""), externalUrl: String(row.external_url ?? ""), mimeType: String(row.mime_type ?? ""), createdAt: String(row.created_at ?? "") };
}

export async function getPublicEquipmentResources(): Promise<EquipmentResource[]> {
  const rows = await supabaseFetch<Array<Record<string, unknown>>>("/rest/v1/equipment_resources?select=*&order=created_at.desc&limit=500");
  return rows.map(mapEquipmentResource);
}

export async function getAdminEquipmentResources(session: AuthSession) {
  requireUserSession(session);
  const rows = await supabaseFetch<Array<Record<string, unknown>>>("/rest/v1/equipment_resources?select=*&order=created_at.desc&limit=500", session);
  return rows.map(mapEquipmentResource);
}

function mapSocialPost(row: Record<string, unknown>): SocialPost {
  return {
    id: String(row.id ?? ""), postType: String(row.post_type ?? "general"), title: String(row.title ?? ""),
    caption: String(row.caption ?? ""), imageUrl: String(row.image_url ?? ""), websiteUrl: String(row.website_url ?? ""),
    facebookStatus: String(row.facebook_status ?? "not_selected"), instagramStatus: String(row.instagram_status ?? "not_selected"),
    facebookError: String(row.facebook_error ?? ""), instagramError: String(row.instagram_error ?? ""),
    createdAt: String(row.created_at ?? ""), publishedAt: String(row.published_at ?? ""),
  };
}

export async function getAdminSocialPosts(session: AuthSession): Promise<SocialPost[]> {
  requireUserSession(session);
  try {
    const rows = await supabaseFetch<Array<Record<string, unknown>>>("/rest/v1/social_posts?select=*&order=created_at.desc&limit=100", session);
    return rows.map(mapSocialPost);
  } catch (error) {
    if (error instanceof Error && (error.message.includes("social_posts") || error.message.includes("schema cache"))) return [];
    throw error;
  }
}

export async function uploadSocialPostImage(session: AuthSession, file: File) {
  requireUserSession(session);
  const safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, "-");
  const path = `${session.user!.id}/social/${Date.now()}-${safeName}`;
  await supabaseFetch(`/storage/v1/object/listing-images/${path}`, session, {
    method: "POST", headers: { "Content-Type": file.type || "application/octet-stream", "x-upsert": "false" }, body: file,
  });
  const { url } = getSupabaseConfig();
  return `${url}/storage/v1/object/public/listing-images/${path}`;
}

export async function saveSocialPost(session: AuthSession, values: Record<string, unknown>): Promise<SocialPost> {
  requireUserSession(session);
  const rows = await supabaseFetch<Array<Record<string, unknown>>>("/rest/v1/social_posts?select=*", session, {
    method: "POST", headers: { Prefer: "return=representation" },
    body: JSON.stringify({ created_by: session.user!.id, ...values }),
  });
  return mapSocialPost(rows[0]);
}

export type Requirement = {
  id: string;
  requiredItem: string;
  equipmentModel: string;
  acceptableCondition: "New" | "Used" | "Refurbished" | "Any";
  details: string;
  posterName: string;
  posterCity: string;
  status: "open" | "fulfilled" | "closed";
  createdAt: string;
  expiresAt: string;
};

type ListingImageUpload = { path: string; publicUrl: string };

export async function getProfile(session: AuthSession) {
  requireUserSession(session);

  const userId = session.user!.id;

  const rows = await supabaseFetch<Array<Record<string, unknown>>>(
    `/rest/v1/profiles?select=id,full_name,phone,role,status,business_name,city,visiting_card_url&id=eq.${encodeURIComponent(
      userId
    )}&limit=1`,
    session
  );

  const row = rows[0];

  if (!row) return null;

  return {
    id: String(row.id),
    fullName: String(row.full_name ?? ""),
    phone: String(row.phone ?? ""),
    role: String(row.role ?? ""),
    status: String(row.status ?? ""),
    businessName: String(row.business_name ?? ""),
    city: String(row.city ?? ""),
    visitingCardUrl: String(row.visiting_card_url ?? ""),
  };
}

type OpenApiSchema = {
  definitions?: Record<string, { properties?: Record<string, unknown> }>;
  components?: { schemas?: Record<string, { properties?: Record<string, unknown> }> };
};

const tableColumnCache = new Map<string, Set<string>>();

const listingFields = {
  userId: ["user_id", "seller_id", "profile_id", "owner_id", "created_by"],
  category: ["category_id", "category"],
  title: ["title", "name"],
  brand: ["brand"],
  model: ["model"],
  condition: ["condition", "equipment_condition"],
  price: ["price", "asking_price", "amount"],
  city: ["city", "location_city", "location"],
  description: ["description", "details"],
  contactName: ["contact_name"],
  contactEmail: ["contact_email", "email"],
  contactPhone: ["contact_phone", "phone", "phone_number"],
  managedSellerId: ["managed_seller_id"],
  status: ["status"],
  quantity: ["quantity"],
  stockLocation: ["stock_location"],
} as const;

const listingImageFields = {
  listingId: ["listing_id"],
  url: ["image_url", "url", "public_url"],
  path: ["storage_path", "path", "file_path"],
  sortOrder: ["sort_order", "position", "display_order"],
  altText: ["alt_text"],
} as const;

function requireUserSession(session: AuthSession) {
  if (!session.access_token) throw new Error("Your session is missing an access token. Please log in again.");
  if (!session.user?.id) throw new Error("Your session is missing a user id. Please log in again.");
}

function explainSupabaseError(message: string) {
  const normalized = message.toLowerCase();
  if (normalized.includes("row-level security") || normalized.includes("violates row-level security")) {
    return `${message} Confirm Supabase RLS allows authenticated users to create their own listing, upload to listing-images, and add image rows for listings they own.`;
  }
  if (normalized.includes("secret api key required")) {
    return "Supabase rejected a request that should use the logged-in user's access token. Please refresh the page and sign in again.";
  }
  return message;
}

export async function supabaseFetch<T>(path: string, session?: AuthSession, init: RequestInit = {}) {
  const { url, key } = getSupabaseConfig();
  const headers = new Headers(init.headers);
  headers.set("apikey", key);
  headers.set("Authorization", `Bearer ${session?.access_token ?? key}`);
  if (init.body && !headers.has("Content-Type") && typeof init.body === "string") headers.set("Content-Type", "application/json");

  const method = String(init.method ?? "GET").toUpperCase();
  const retryable = method === "GET" || method === "PATCH" || method === "PUT";
  let response: Response | null = null;

  for (let attempt = 0; attempt < (retryable ? 3 : 1); attempt++) {
    try {
      response = await fetch(`${url}${path}`, { ...init, headers });
      break;
    } catch (error) {
      if (attempt === (retryable ? 2 : 0)) {
        throw new Error(
          error instanceof TypeError
            ? "Connection to the database was interrupted. Please check your internet and try again."
            : error instanceof Error
              ? error.message
              : "Database request failed."
        );
      }

      await new Promise((resolve) =>
        setTimeout(resolve, 700 * (attempt + 1))
      );
    }
  }

  if (!response) throw new Error("Database request failed.");
  let text = await response.text();
  let data = text ? JSON.parse(text) : null;

  if (!response.ok && session?.refresh_token) {
    const authMessage = String(
      data?.message || data?.msg || data?.error_description || data?.error || ""
    ).toLowerCase();
    const invalidJwt =
      authMessage.includes("jwt issued at future") ||
      authMessage.includes("jwt expired") ||
      authMessage.includes("invalid jwt");

    if (invalidJwt) {
      const refreshed = await refreshAuthSession(session);
      headers.set("Authorization", `Bearer ${refreshed.access_token}`);
      response = await fetch(`${url}${path}`, { ...init, headers });
      text = await response.text();
      data = text ? JSON.parse(text) : null;
    }
  }

  if (!response.ok) {
    const message = data?.message || data?.msg || data?.error_description || data?.error || `Supabase request failed (${response.status})`;
    throw new Error(explainSupabaseError(String(message)));
  }

  return data as T;
}

async function tableColumns(session: AuthSession, table: string) {
  const cached = tableColumnCache.get(table);
  if (cached?.size) return cached;

  const fieldMap = table === "listings" ? listingFields : listingImageFields;
  const candidates = [...new Set(Object.values(fieldMap).flat())];
  const columns = new Set<string>();

  try {
    const schema = await supabaseFetch<OpenApiSchema>(
      "/rest/v1/",
      session,
      {
        headers: {
          Accept: "application/openapi+json",
        },
      }
    );

    const properties =
      schema.definitions?.[table]?.properties ??
      schema.components?.schemas?.[table]?.properties;

    for (const column of candidates) {
      if (properties && column in properties) columns.add(column);
    }
  } catch {
    // Fall back to individual checks for older PostgREST configurations.
  }

  if (!columns.size) {
    for (const column of candidates) {
      try {
        await supabaseFetch<unknown[]>(
          `/rest/v1/${table}?select=${encodeURIComponent(column)}&limit=0`,
          session
        );
        columns.add(column);
      } catch {
        // Column does not exist or is not exposed; skip it.
      }
    }
  }

  if (!columns.size) {
    throw new Error(
      `Could not detect usable columns for the ${table} table in Supabase.`
    );
  }

  tableColumnCache.set(table, columns);
  return columns;
}

function setExisting(
  payload: Record<string, unknown>,
  columns: Set<string>,
  candidates: readonly string[],
  value: unknown,
) {
  const column = candidates.find((candidate) => columns.has(candidate));
  if (column && value !== undefined && value !== "") payload[column] = value;
}

export async function getCategories(session?: AuthSession) {
  try {
    const rows = await supabaseFetch<Array<Record<string, unknown>>>(
      "/rest/v1/categories?select=id,name&order=name.asc",
      session
    );

    return rows.map((row) => ({
      id: String(row.id),
      name: String(row.name ?? row.id),
    }));
  } catch {
    try {
      const rows = await supabaseFetch<Array<Record<string, unknown>>>(
        "/rest/v1/categories?select=id,title&order=title.asc",
        session
      );

      return rows.map((row) => ({
        id: String(row.id),
        name: String(row.title ?? row.id),
      }));
    } catch {
      return [];
    }
  }
}

export async function createListing(session: AuthSession, values: Record<string, string>) {
  requireUserSession(session);
  const user = session.user!;
  const columns = await tableColumns(session, "listings");
  const payload: Record<string, unknown> = {};

  setExisting(payload, columns, listingFields.userId, user.id);
payload.seller_id = user.id;
  setExisting(payload, columns, listingFields.managedSellerId, values.managedSellerId);
setExisting(payload, columns, listingFields.category, values.categoryId);
  setExisting(payload, columns, listingFields.title, values.title.trim());
  setExisting(payload, columns, listingFields.brand, values.brand?.trim());
  setExisting(payload, columns, listingFields.model, values.model?.trim());
  setExisting(payload, columns, listingFields.condition, values.condition);
  setExisting(payload, columns, listingFields.price, Number(values.price));
  setExisting(payload, columns, listingFields.city, values.city.trim());
  setExisting(payload, columns, listingFields.description, values.description.trim());
  setExisting(payload, columns, listingFields.contactName, values.contactName?.trim());
  setExisting(payload, columns, listingFields.contactEmail, values.contactEmail?.trim());
  setExisting(payload, columns, listingFields.contactPhone, values.contactPhone?.trim());
  setExisting(payload, columns, listingFields.status, "active");
  setExisting(payload, columns, listingFields.quantity, Math.max(0, Number(values.quantity || "1")));
  setExisting(payload, columns, listingFields.stockLocation, values.stockLocation?.trim());

  const rows = await supabaseFetch<Array<{ id: string }>>('/rest/v1/listings?select=id', session, {
    method: "POST",
    headers: { Prefer: "return=representation" },
    body: JSON.stringify(payload),
  });

  return rows[0];
}

function mapRequirement(row: Record<string, unknown>): Requirement {
  return {
    id: String(row.id ?? ""),
    requiredItem: String(row.required_item ?? ""),
    equipmentModel: String(row.equipment_model ?? ""),
    acceptableCondition: String(row.acceptable_condition ?? "Any") as Requirement["acceptableCondition"],
    details: String(row.details ?? ""),
    posterName: String(row.poster_name ?? "Marketplace Buyer"),
    posterCity: String(row.poster_city ?? ""),
    status: String(row.status ?? "open") as Requirement["status"],
    createdAt: String(row.created_at ?? ""),
    expiresAt: String(row.expires_at ?? ""),
  };
}

export async function createRequirement(session: AuthSession, values: Record<string, string>) {
  requireUserSession(session);
  const profile = await getProfile(session);
  const posterName = profile?.businessName || profile?.fullName || session.user?.email || "Marketplace Buyer";
  const rows = await supabaseFetch<Array<Record<string, unknown>>>(
    "/rest/v1/requirements?select=*",
    session,
    {
      method: "POST",
      headers: { Prefer: "return=representation" },
      body: JSON.stringify({
        user_id: session.user!.id,
        required_item: values.requiredItem.trim(),
        equipment_model: values.equipmentModel.trim(),
        acceptable_condition: values.acceptableCondition,
        details: values.details.trim(),
        poster_name: posterName,
        poster_city: profile?.city || null,
      }),
    }
  );
  return mapRequirement(rows[0]);
}

export async function getPublicRequirements(): Promise<Requirement[]> {
  const now = new Date().toISOString();
  const rows = await supabaseFetch<Array<Record<string, unknown>>>(
    `/rest/v1/requirements?select=*&status=eq.open&expires_at=gt.${encodeURIComponent(now)}&order=created_at.desc&limit=6`
  );
  return rows.map(mapRequirement);
}

export async function getMyRequirements(session: AuthSession): Promise<Requirement[]> {
  requireUserSession(session);
  const rows = await supabaseFetch<Array<Record<string, unknown>>>(
    `/rest/v1/requirements?select=*&user_id=eq.${encodeURIComponent(session.user!.id)}&order=created_at.desc`,
    session
  );
  return rows.map(mapRequirement);
}

export async function updateRequirementStatus(
  session: AuthSession,
  id: string,
  status: Requirement["status"]
) {
  requireUserSession(session);
  await supabaseFetch(
    `/rest/v1/requirements?id=eq.${encodeURIComponent(id)}`,
    session,
    {
      method: "PATCH",
      headers: { Prefer: "return=minimal" },
      body: JSON.stringify({ status }),
    }
  );
}
export type PublicListing = {
  id: string;
  title: string;
  category: string;
  price: number;
  city: string;
  condition: string;
  imageUrl: string;
  brand: string;
model: string;
status: string;
};

export async function getPublicListings(
  session?: AuthSession
): Promise<PublicListing[]> {
  const now = new Date().toISOString();

  const rows = await supabaseFetch<
    Array<Record<string, unknown>>
  >(
    `/rest/v1/listings?select=id,title,brand,model,price,city,condition,status,expires_at,categories(name),listing_images(image_url,sort_order)&status=in.(active,out_of_stock)&or=(expires_at.is.null,expires_at.gt.${encodeURIComponent(now)})&order=created_at.desc`,
    session
  );

  return rows.map((row) => {
    const category =
      row.categories as { name?: string } | null;

    const images = Array.isArray(row.listing_images)
      ? (
          row.listing_images as Array<{
            image_url?: string;
            sort_order?: number;
          }>
        ).sort(
          (a, b) =>
            (a.sort_order ?? 0) -
            (b.sort_order ?? 0)
        )
      : [];

    return {
      id: String(row.id ?? ""),
      title: String(row.title ?? ""),
      category: String(
        category?.name ?? "Medical Equipment"
      ),
      price: Number(row.price ?? 0),
      city: String(row.city ?? ""),
      condition: String(row.condition ?? ""),
      brand: String(row.brand ?? ""),
      model: String(row.model ?? ""),
      status: String(row.status ?? "active"),
      imageUrl: String(
        images[0]?.image_url ?? ""
      ),
    };
  });
}
export async function uploadListingImage(session: AuthSession, listingId: string, file: File) {
  requireUserSession(session);
  const form = new FormData();
  form.set("listingId", listingId);
  form.set("file", file);

  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const response = await fetch("/api/listings/upload-image", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${session.access_token}`,
        },
        body: form,
      });

      const text = await response.text();
      const result = text ? JSON.parse(text) : {};

      if (!response.ok) {
        throw new Error(result.error || `Upload failed (${response.status}).`);
      }

      return {
        path: String(result.path ?? ""),
        publicUrl: String(result.publicUrl ?? ""),
      };
    } catch (error) {
      if (attempt === 2) {
        throw new Error(
          error instanceof Error && !/failed to fetch/i.test(error.message)
            ? `Could not upload ${file.name}: ${error.message}`
            : `Could not upload ${file.name}. Please check your internet and try again.`
        );
      }

      await new Promise((resolve) => setTimeout(resolve, 900 * (attempt + 1)));
    }
  }

  throw new Error(`Could not upload ${file.name}.`);
}
export async function uploadListingBrochure(session: AuthSession, listingId: string, file: File) {
  requireUserSession(session);
  if (file.type !== "application/pdf") throw new Error("Brochure must be a PDF file.");
  const user = session.user!;
  const safeName = file.name.toLowerCase().replace(/[^a-z0-9.]+/g, "-").replace(/^-+|-+$/g, "") || "brochure.pdf";
  const path = `${user.id}/${listingId}/brochure/${crypto.randomUUID()}-${safeName}`;
  await supabaseFetch(`/storage/v1/object/listing-images/${path}`, session, {
    method: "POST",
    headers: { "Content-Type": "application/pdf", "x-upsert": "false" },
    body: file,
  });
  const { url } = getSupabaseConfig();
  const publicUrl = `${url}/storage/v1/object/public/listing-images/${path}`;
  await supabaseFetch(`/rest/v1/listings?id=eq.${encodeURIComponent(listingId)}&seller_id=eq.${encodeURIComponent(user.id)}`, session, {
    method: "PATCH",
    headers: { Prefer: "return=minimal" },
    body: JSON.stringify({ brochure_url: publicUrl }),
  });
  return publicUrl;
}
export async function uploadVisitingCard(
  session: AuthSession,
  file: File
) {
  requireUserSession(session);

  const user = session.user!;

  const safeName =
    file.name
      .toLowerCase()
      .replace(/[^a-z0-9.]+/g, "-")
      .replace(/^-+|-+$/g, "") || "visiting-card";

  const path = `${user.id}/${crypto.randomUUID()}-${safeName}`;

  await supabaseFetch(
    `/storage/v1/object/visiting-cards/${path}`,
    session,
    {
      method: "POST",
      headers: {
        "Content-Type": file.type || "application/octet-stream",
        "x-upsert": "false",
      },
      body: file,
    }
  );

  return {
    path,
  };
}
export async function saveListingImages(
  session: AuthSession,
  listingId: string,
  images: ListingImageUpload[],
  startSortOrder = 0
) {
  requireUserSession(session);

  if (!images.length) return;

  const columns = await tableColumns(
    session,
    "listing_images"
  );

  const rows = images.map((image, index) => {
    const row: Record<string, unknown> = {};

    setExisting(
      row,
      columns,
      listingImageFields.listingId,
      listingId
    );

    setExisting(
      row,
      columns,
      listingImageFields.url,
      image.publicUrl
    );

    setExisting(
      row,
      columns,
      listingImageFields.path,
      image.path
    );

    setExisting(
      row,
      columns,
      listingImageFields.sortOrder,
      startSortOrder + index
    );

    setExisting(
      row,
      columns,
      listingImageFields.altText,
      `Equipment image ${
        startSortOrder + index + 1
      }`
    );

    return row;
  });

  await supabaseFetch(
    "/rest/v1/listing_images",
    session,
    {
      method: "POST",
      body: JSON.stringify(rows),
    }
  );
}
export type EditableListingImage = {
  id: string;
  imageUrl: string;
  sortOrder: number;
};

export async function getListingImagesForEdit(
  session: AuthSession,
  listingId: string
): Promise<EditableListingImage[]> {
  requireUserSession(session);

  const rows = await supabaseFetch<
    Array<Record<string, unknown>>
  >(
    `/rest/v1/listing_images?select=id,image_url,sort_order&listing_id=eq.${encodeURIComponent(
      listingId
    )}&order=sort_order.asc`,
    session
  );

  return rows.map((row) => ({
    id: String(row.id ?? ""),
    imageUrl: String(row.image_url ?? ""),
    sortOrder: Number(row.sort_order ?? 0),
  }));
}

export async function deleteListingImage(
  session: AuthSession,
  listingId: string,
  imageId: string,
  imageUrl?: string
) {
  requireUserSession(session);

  await supabaseFetch(
    `/rest/v1/listing_images?id=eq.${encodeURIComponent(
      imageId
    )}&listing_id=eq.${encodeURIComponent(
      listingId
    )}`,
    session,
    {
      method: "DELETE",
      headers: {
        Prefer: "return=minimal",
      },
    }
  );

  // Best-effort storage cleanup.
  if (imageUrl) {
    const marker =
      "/storage/v1/object/public/listing-images/";

    const markerIndex = imageUrl.indexOf(marker);

    if (markerIndex >= 0) {
      const path = imageUrl.slice(
        markerIndex + marker.length
      );

      if (path) {
        try {
          await supabaseFetch(
            `/storage/v1/object/listing-images/${path}`,
            session,
            {
              method: "DELETE",
            }
          );
        } catch (error) {
          console.error(
            "Could not delete storage object:",
            error
          );
        }
      }
    }
  }
}
export async function getListingById(
  id: string,
  session?: AuthSession
) {
  const rows = await supabaseFetch<
    Array<Record<string, unknown>>
  >(
    `/rest/v1/listings?select=*,categories(name),listing_images(image_url,sort_order),managed_sellers(company_name,contact_person,phone,city,website,status)&id=eq.${encodeURIComponent(
      id
    )}&limit=1`,
    session
  );

  const row = rows[0];

  if (!row) return null;

  const sellerId = String(row.seller_id ?? "");
  const managedSeller = row.managed_sellers as Record<string, unknown> | null;

  let sellerProfile: Record<string, unknown> | null = null;

  if (sellerId) {
    const profiles = await supabaseFetch<
      Array<Record<string, unknown>>
    >(
      `/rest/v1/profiles?select=id,full_name,phone,business_name,city,status,visiting_card_url&id=eq.${encodeURIComponent(
        sellerId
      )}&limit=1`,
      session
    );

    sellerProfile = profiles[0] ?? null;
  }

  const category =
    row.categories as { name?: string } | null;

  const images = Array.isArray(row.listing_images)
    ? (
        row.listing_images as Array<{
          image_url?: string;
          sort_order?: number;
        }>
      )
        .sort(
          (a, b) =>
            (a.sort_order ?? 0) -
            (b.sort_order ?? 0)
        )
        .map((image) =>
          String(image.image_url ?? "")
        )
        .filter(Boolean)
    : [];

  return {
    id: String(row.id),

    title: String(
      row.title ??
        row.name ??
        ""
    ),

    category: String(
      category?.name ??
        "Medical Equipment"
    ),

    price: Number(
      row.price ??
        row.asking_price ??
        row.amount ??
        0
    ),

    city: String(
      row.city ??
        row.location_city ??
        row.location ??
        ""
    ),

    condition: String(
      row.condition ??
        row.equipment_condition ??
        ""
    ),

    description: String(
      row.description ??
        row.details ??
        ""
    ),

    brand: String(row.brand ?? ""),

    model: String(row.model ?? ""),

    contactName: String(
      row.contact_name ??
        row.seller_name ??
        managedSeller?.contact_person ??
        sellerProfile?.full_name ??
        ""
    ),

    contactEmail: String(
      row.contact_email ??
        row.email ??
        ""
    ),

    contactPhone: String(
      row.contact_phone ??
        row.phone ??
        row.phone_number ??
        managedSeller?.phone ??
        sellerProfile?.phone ??
        ""
    ),

    sellerId,

    sellerFullName: String(
      managedSeller?.contact_person ?? sellerProfile?.full_name ?? ""
    ),

    sellerBusinessName: String(
      managedSeller?.company_name ?? sellerProfile?.business_name ?? ""
    ),

    sellerCity: String(
      managedSeller?.city ?? sellerProfile?.city ?? ""
    ),

    sellerPhone: String(
      managedSeller?.phone ?? sellerProfile?.phone ?? ""
    ),

    sellerStatus: String(
      managedSeller?.status ?? sellerProfile?.status ?? ""
    ),

    sellerVisitingCardUrl: managedSeller
      ? ""
      : String(sellerProfile?.visiting_card_url ?? ""),

    status: String(row.status ?? "active"),

    brochureUrl: String(row.brochure_url ?? ""),

    images,
  };
}
export async function updateProfile(
  session: AuthSession,
  values: {
    fullName: string;
    phone: string;
    businessName: string;
    city: string;
    visitingCardUrl?: string;
  }
) {
  requireUserSession(session);

  const userId = session.user!.id;

  const payload: Record<string, unknown> = {
    full_name: values.fullName,
    phone: values.phone,
    business_name: values.businessName,
    city: values.city,
    role: "seller",
    status: "approved",
  };

  if (typeof values.visitingCardUrl === "string") {
    payload.visiting_card_url = values.visitingCardUrl;
  }

  await supabaseFetch(
    `/rest/v1/profiles?id=eq.${encodeURIComponent(userId)}`,
    session,
    {
      method: "PATCH",
      headers: {
        Prefer: "return=minimal",
      },
      body: JSON.stringify(payload),
    }
  );
}

export async function initializeSellerProfile(
  session: AuthSession,
  values: {
    fullName: string;
    phone: string;
    businessName: string;
    city: string;
  }
) {
  requireUserSession(session);

  await supabaseFetch(
    "/rest/v1/profiles?on_conflict=id",
    session,
    {
      method: "POST",
      headers: {
        Prefer: "resolution=merge-duplicates,return=minimal",
      },
      body: JSON.stringify({
        id: session.user!.id,
        full_name: values.fullName,
        phone: values.phone,
        business_name: values.businessName,
        city: values.city,
        role: "seller",
        status: "approved",
      }),
    }
  );
}
export type SellerListing = {
  id: string;
  title: string;
  price: number;
  city: string;
  condition: string;
  status: string;
  imageUrl: string;
  images: string[];
  expiresAt: string;
  quantity: number;
  stockLocation: string;
};

export async function getSellerListings(
  session: AuthSession
): Promise<SellerListing[]> {
  requireUserSession(session);

  const userId = session.user!.id;

  const rows = await supabaseFetch<
    Array<Record<string, unknown>>
  >(
    `/rest/v1/listings?select=id,title,price,city,condition,status,quantity,stock_location,expires_at,listing_images(image_url,sort_order)&seller_id=eq.${encodeURIComponent(
      userId
    )}&order=created_at.desc`,
    session
  );

  return rows.map((row) => {
    const images = Array.isArray(row.listing_images)
      ? (
          row.listing_images as Array<{
            image_url?: string;
            sort_order?: number;
          }>
        ).sort(
          (a, b) =>
            (a.sort_order ?? 0) -
            (b.sort_order ?? 0)
        )
      : [];

    return {
      id: String(row.id ?? ""),
      title: String(row.title ?? ""),
      price: Number(row.price ?? 0),
      city: String(row.city ?? ""),
      condition: String(row.condition ?? ""),
      status: String(row.status ?? ""),
      imageUrl: String(images[0]?.image_url ?? ""),
      images: images
        .map((image) => String(image.image_url ?? ""))
        .filter(Boolean),
      expiresAt: String(row.expires_at ?? ""),
      quantity: Math.max(0, Number(row.quantity ?? 1)),
      stockLocation: String(row.stock_location ?? ""),
    };
  });
}

export async function updateListingInventory(
  session: AuthSession,
  listingId: string,
  quantity: number
) {
  requireUserSession(session);
  const userId = session.user!.id;
  const safeQuantity = Math.max(0, Math.floor(quantity));

  await supabaseFetch(
    `/rest/v1/listings?id=eq.${encodeURIComponent(listingId)}&seller_id=eq.${encodeURIComponent(userId)}`,
    session,
    {
      method: "PATCH",
      headers: { Prefer: "return=minimal" },
      body: JSON.stringify({ quantity: safeQuantity }),
    }
  );

  return safeQuantity;
}

export async function updateListingStockLocation(
  session: AuthSession,
  listingId: string,
  stockLocation: string
) {
  requireUserSession(session);
  const userId = session.user!.id;
  const cleanLocation = stockLocation.trim().slice(0, 180);
  await supabaseFetch(
    `/rest/v1/listings?id=eq.${encodeURIComponent(listingId)}&seller_id=eq.${encodeURIComponent(userId)}`,
    session,
    {
      method: "PATCH",
      headers: { Prefer: "return=minimal" },
      body: JSON.stringify({ stock_location: cleanLocation || null }),
    }
  );
  return cleanLocation;
}
export async function getVisitingCardSignedUrl(
  session: AuthSession,
  path: string
) {
  requireUserSession(session);

  if (!path) return "";

  const data = await supabaseFetch<{
    signedURL?: string;
    signedUrl?: string;
  }>(
    `/storage/v1/object/sign/visiting-cards/${path}`,
    session,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        expiresIn: 3600,
      }),
    }
  );

  const signedPath = String(
    data.signedURL ?? data.signedUrl ?? ""
  );

  if (!signedPath) return "";

  if (
    signedPath.startsWith("http://") ||
    signedPath.startsWith("https://")
  ) {
    return signedPath;
  }

  const { url } = getSupabaseConfig();

  if (signedPath.startsWith("/storage/v1/")) {
    return `${url}${signedPath}`;
  }

  if (signedPath.startsWith("/object/")) {
    return `${url}/storage/v1${signedPath}`;
  }

  return `${url}/storage/v1/${signedPath.replace(/^\/+/, "")}`;
}
export async function updateListing(
  session: AuthSession,
  listingId: string,
  values: Record<string, string>
) {
  requireUserSession(session);

  const user = session.user!;
  const columns = await tableColumns(session, "listings");
  const payload: Record<string, unknown> = {};

  setExisting(payload, columns, listingFields.category, values.categoryId);
  setExisting(payload, columns, listingFields.title, values.title?.trim());
  setExisting(payload, columns, listingFields.brand, values.brand?.trim());
  setExisting(payload, columns, listingFields.model, values.model?.trim());
  setExisting(payload, columns, listingFields.condition, values.condition);
  setExisting(payload, columns, listingFields.price, Number(values.price));
  setExisting(payload, columns, listingFields.city, values.city?.trim());
  setExisting(
    payload,
    columns,
    listingFields.description,
    values.description?.trim()
  );
  setExisting(
    payload,
    columns,
    listingFields.contactName,
    values.contactName?.trim()
  );
  setExisting(
    payload,
    columns,
    listingFields.contactEmail,
    values.contactEmail?.trim()
  );
  setExisting(
    payload,
    columns,
    listingFields.contactPhone,
    values.contactPhone?.trim()
  );

  await supabaseFetch(
    `/rest/v1/listings?id=eq.${encodeURIComponent(
      listingId
    )}&seller_id=eq.${encodeURIComponent(user.id)}`,
    session,
    {
      method: "PATCH",
      headers: {
        Prefer: "return=minimal",
      },
      body: JSON.stringify(payload),
    }
  );
}
export async function deleteListing(
  session: AuthSession,
  listingId: string
) {
  requireUserSession(session);

  const user = session.user!;

  await supabaseFetch(
    `/rest/v1/listings?id=eq.${encodeURIComponent(
      listingId
    )}&seller_id=eq.${encodeURIComponent(user.id)}`,
    session,
    {
      method: "DELETE",
      headers: {
        Prefer: "return=minimal",
      },
    }
  );
}
export async function updateListingStatus(
  listingId: string,
  status: "active" | "sold" | "draft" | "out_of_stock",
  session: AuthSession
) {
  requireUserSession(session);

  const userId = session.user!.id;

  await supabaseFetch(
    `/rest/v1/listings?id=eq.${encodeURIComponent(
      listingId
    )}&seller_id=eq.${encodeURIComponent(userId)}`,
    session,
    {
      method: "PATCH",
      headers: {
        Prefer: "return=minimal",
      },
      body: JSON.stringify({
        status,
      }),
    }
  );
}


      
export type AdminSellerProfile = {
  id: string;
  fullName: string;
  businessName: string;
  phone: string;
  city: string;
  role: string;
  status: string;
  visitingCardUrl: string;
  createdAt: string;
};

export async function getPendingSellers(
  session: AuthSession
): Promise<AdminSellerProfile[]> {
  requireUserSession(session);

  const rows = await supabaseFetch<
    Array<Record<string, unknown>>
  >(
    `/rest/v1/profiles?select=id,full_name,business_name,phone,city,role,status,visiting_card_url,created_at&status=eq.pending&order=created_at.asc`,
    session
  );

  return rows.map((row) => ({
    id: String(row.id),
    fullName: String(row.full_name ?? ""),
    businessName: String(row.business_name ?? ""),
    phone: String(row.phone ?? ""),
    city: String(row.city ?? ""),
    role: String(row.role ?? ""),
    status: String(row.status ?? ""),
    visitingCardUrl: String(row.visiting_card_url ?? ""),
    createdAt: String(row.created_at ?? ""),
  }));
}

export async function updateSellerApproval(
  session: AuthSession,
  sellerId: string,
  status: "approved" | "rejected"
) {
  requireUserSession(session);

  await supabaseFetch(
    `/rest/v1/profiles?id=eq.${encodeURIComponent(sellerId)}`,
    session,
    {
      method: "PATCH",
      headers: {
        Prefer: "return=minimal",
      },
      body: JSON.stringify({
        status,
      }),
    }
  );
}
export async function getAdminSellers(
  session: AuthSession
): Promise<AdminSellerProfile[]> {
  requireUserSession(session);

  const rows = await supabaseFetch<
    Array<Record<string, unknown>>
  >(
    `/rest/v1/profiles?select=id,full_name,business_name,phone,city,role,status,visiting_card_url,created_at&role=in.(seller,buyer)&order=created_at.desc`,
    session
  );

  return rows.map((row) => ({
    id: String(row.id),
    fullName: String(row.full_name ?? ""),
    businessName: String(row.business_name ?? ""),
    phone: String(row.phone ?? ""),
    city: String(row.city ?? ""),
    role: String(row.role ?? ""),
    status: String(row.status ?? ""),
    visitingCardUrl: String(
      row.visiting_card_url ?? ""
    ),
    createdAt: String(row.created_at ?? ""),
  }));
}

export async function convertBuyerToApprovedSeller(
  session: AuthSession,
  userId: string
) {
  requireUserSession(session);

  await supabaseFetch(
    `/rest/v1/profiles?id=eq.${encodeURIComponent(userId)}`,
    session,
    {
      method: "PATCH",
      headers: {
        Prefer: "return=minimal",
      },
      body: JSON.stringify({
        role: "seller",
        status: "approved",
      }),
    }
  );
}

export type AdminListing = {
  id: string; title: string; sellerId: string; price: number; city: string;
  status: string; createdAt: string; sellerName: string; sellerBusinessName: string;
};

export async function getAdminListings(session: AuthSession): Promise<AdminListing[]> {
  requireUserSession(session);
  const rows = await supabaseFetch<Array<Record<string, unknown>>>(
    "/rest/v1/listings?select=id,title,seller_id,price,city,status,created_at&order=created_at.desc",
    session
  );
  return rows.map((row) => ({ id: String(row.id ?? ""), title: String(row.title ?? ""), sellerId: String(row.seller_id ?? ""), price: Number(row.price ?? 0), city: String(row.city ?? ""), status: String(row.status ?? ""), createdAt: String(row.created_at ?? ""), sellerName: "", sellerBusinessName: "" }));
}

export async function updateAdminListingStatus(session: AuthSession, listingId: string, status: "active" | "sold" | "draft" | "out_of_stock") {
  requireUserSession(session);
  await supabaseFetch(`/rest/v1/listings?id=eq.${encodeURIComponent(listingId)}`, session, { method: "PATCH", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ status }) });
}

export type AdminReport = { id: string; reporterId: string; targetId: string; targetType: string; reason: string; description: string; status: string; createdAt: string };

export async function getAdminReports(session: AuthSession): Promise<AdminReport[]> {
  requireUserSession(session);
  const rows = await supabaseFetch<Array<Record<string, unknown>>>("/rest/v1/reports?select=id,reporter_id,target_id,target_type,reason,description,status,created_at&order=created_at.desc", session);
  return rows.map((row) => ({ id: String(row.id ?? ""), reporterId: String(row.reporter_id ?? ""), targetId: String(row.target_id ?? ""), targetType: String(row.target_type ?? ""), reason: String(row.reason ?? ""), description: String(row.description ?? ""), status: String(row.status ?? "pending"), createdAt: String(row.created_at ?? "") }));
}

export async function updateAdminReportStatus(session: AuthSession, reportId: string, status: "reviewed" | "resolved" | "dismissed") {
  requireUserSession(session);
  await supabaseFetch(`/rest/v1/reports?id=eq.${encodeURIComponent(reportId)}`, session, { method: "PATCH", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ status }) });
}

export async function recordSearchEvent(query: string, resultCount: number, city: string, category: string) {
  const normalized = query.trim().replace(/\s+/g, " ").slice(0, 120);
  if (normalized.length < 2) return;
  await supabaseFetch("/rest/v1/search_events", undefined, {
    method: "POST",
    headers: { Prefer: "return=minimal" },
    body: JSON.stringify({ query: normalized, result_count: Math.max(0, resultCount), city: city || null, category: category || null }),
  });
}

export type SearchInsight = { query: string; searches: number; noResults: number; lastSearchedAt: string };

export async function getAdminSearchInsights(session: AuthSession): Promise<SearchInsight[]> {
  requireUserSession(session);
  try {
    const rows = await supabaseFetch<Array<Record<string, unknown>>>(
      "/rest/v1/search_events?select=query,result_count,created_at&order=created_at.desc&limit=2000",
      session
    );
    const grouped = new Map<string, SearchInsight>();
    for (const row of rows) {
      const query = String(row.query ?? "").trim();
      if (!query) continue;
      const key = query.toLowerCase();
      const current = grouped.get(key) ?? { query, searches: 0, noResults: 0, lastSearchedAt: String(row.created_at ?? "") };
      current.searches += 1;
      if (Number(row.result_count ?? 0) === 0) current.noResults += 1;
      grouped.set(key, current);
    }
    return [...grouped.values()].sort((a, b) => b.searches - a.searches || b.noResults - a.noResults);
  } catch {
    return [];
  }
}

export type ManagedSeller = {
  id: string; companyName: string; contactPerson: string; phone: string;
  city: string; website: string; sourceUrl: string; status: string; createdAt: string;
};

export async function getManagedSellers(session: AuthSession): Promise<ManagedSeller[]> {
  requireUserSession(session);
  const rows = await supabaseFetch<Array<Record<string, unknown>>>(
    "/rest/v1/managed_sellers?select=id,company_name,contact_person,phone,city,website,source_url,status,created_at&order=company_name.asc",
    session
  );
  return rows.map((row) => ({
    id: String(row.id ?? ""), companyName: String(row.company_name ?? ""),
    contactPerson: String(row.contact_person ?? ""), phone: String(row.phone ?? ""),
    city: String(row.city ?? ""), website: String(row.website ?? ""),
    sourceUrl: String(row.source_url ?? ""), status: String(row.status ?? "active"),
    createdAt: String(row.created_at ?? ""),
  }));
}

export async function createManagedSeller(session: AuthSession, values: Record<string, string>): Promise<ManagedSeller> {
  requireUserSession(session);
  const rows = await supabaseFetch<Array<Record<string, unknown>>>("/rest/v1/managed_sellers?select=*", session, {
    method: "POST", headers: { Prefer: "return=representation" },
    body: JSON.stringify({
      company_name: values.companyName.trim(), contact_person: values.contactPerson.trim(),
      phone: values.phone.trim(), city: values.city.trim(), website: values.website?.trim() || null,
      source_url: values.sourceUrl?.trim() || null, created_by: session.user!.id,
    }),
  });
  const row = rows[0];
  return { id: String(row.id), companyName: String(row.company_name), contactPerson: String(row.contact_person ?? ""), phone: String(row.phone), city: String(row.city), website: String(row.website ?? ""), sourceUrl: String(row.source_url ?? ""), status: String(row.status ?? "active"), createdAt: String(row.created_at ?? "") };
}
export async function getFavoriteListingIds(
  session: AuthSession
): Promise<string[]> {
  requireUserSession(session);

  const userId = session.user!.id;

  const rows = await supabaseFetch<
    Array<Record<string, unknown>>
  >(
    `/rest/v1/favorites?select=listing_id&user_id=eq.${encodeURIComponent(
      userId
    )}`,
    session
  );

  return rows
    .map((row) => String(row.listing_id ?? ""))
    .filter(Boolean);
}

export async function addFavorite(
  session: AuthSession,
  listingId: string
) {
  requireUserSession(session);

  const userId = session.user!.id;

  await supabaseFetch(
    "/rest/v1/favorites",
    session,
    {
      method: "POST",
      headers: {
        Prefer: "return=minimal",
      },
      body: JSON.stringify({
        user_id: userId,
        listing_id: listingId,
      }),
    }
  );
}

export async function removeFavorite(
  session: AuthSession,
  listingId: string
) {
  requireUserSession(session);

  const userId = session.user!.id;

  await supabaseFetch(
    `/rest/v1/favorites?user_id=eq.${encodeURIComponent(
      userId
    )}&listing_id=eq.${encodeURIComponent(listingId)}`,
    session,
    {
      method: "DELETE",
      headers: {
        Prefer: "return=minimal",
      },
    }
  );
}
export type PublicSeller = {
  id: string;
  fullName: string;
  businessName: string;
  city: string;
  activeListingCount: number;
  isManaged: boolean;
};

export async function getPublicSellers(): Promise<PublicSeller[]> {
  const now = new Date().toISOString();
  const [rows, managedRows, managedListingRows] = await Promise.all([
    supabaseFetch<Array<Record<string, unknown>>>(
      "/rest/v1/rpc/get_public_sellers",
      undefined,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      }
    ),
    supabaseFetch<Array<Record<string, unknown>>>(
      "/rest/v1/managed_sellers?select=id,company_name,contact_person,city&status=in.(active,claimed)&order=company_name.asc"
    ),
    supabaseFetch<Array<Record<string, unknown>>>(
      `/rest/v1/listings?select=managed_seller_id&managed_seller_id=not.is.null&status=in.(active,out_of_stock)&expires_at=gt.${encodeURIComponent(now)}`
    ),
  ]);

  const managedListingCounts = new Map<string, number>();
  for (const listing of managedListingRows) {
    const id = String(listing.managed_seller_id ?? "");
    if (id) managedListingCounts.set(id, (managedListingCounts.get(id) ?? 0) + 1);
  }

  const registeredSellers = rows.map((row) => ({
    id: String(row.id ?? ""),
    fullName: String(row.full_name ?? ""),
    businessName: String(row.business_name ?? ""),
    city: String(row.city ?? ""),
    activeListingCount: Number(row.active_listing_count ?? 0),
    isManaged: false,
  }));

  const managedSellers = managedRows.map((row) => {
    const rawId = String(row.id ?? "");
    return {
      id: `managed-${rawId}`,
      fullName: String(row.contact_person ?? ""),
      businessName: String(row.company_name ?? ""),
      city: String(row.city ?? ""),
      activeListingCount: managedListingCounts.get(rawId) ?? 0,
      isManaged: true,
    };
  });

  return [...registeredSellers, ...managedSellers];
}
export async function getPublicSellerById(
  sellerId: string
): Promise<PublicSeller | null> {
  const sellers = await getPublicSellers();

  return (
    sellers.find(
      (seller) => seller.id === sellerId
    ) ?? null
  );
}

export async function getPublicSellerListings(
  sellerId: string
): Promise<PublicListing[]> {
  const now = new Date().toISOString();
  const isManaged = sellerId.startsWith("managed-");
  const rawSellerId = isManaged ? sellerId.slice("managed-".length) : sellerId;
  const sellerFilter = isManaged ? "managed_seller_id" : "seller_id";

  const rows = await supabaseFetch<
    Array<Record<string, unknown>>
  >(
    `/rest/v1/listings?select=id,title,price,city,condition,brand,model,status,expires_at,categories(name),listing_images(image_url,sort_order)&${sellerFilter}=eq.${encodeURIComponent(
      rawSellerId
    )}&status=in.(active,out_of_stock)&expires_at=gt.${encodeURIComponent(
      now
    )}&order=created_at.desc`
  );

  return rows.map((row) => {
    const category =
      row.categories as { name?: string } | null;

    const images = Array.isArray(row.listing_images)
      ? (
          row.listing_images as Array<{
            image_url?: string;
            sort_order?: number;
          }>
        ).sort(
          (a, b) =>
            (a.sort_order ?? 0) -
            (b.sort_order ?? 0)
        )
      : [];

    return {
      id: String(row.id ?? ""),
      title: String(row.title ?? ""),
      category: String(
        category?.name ?? "Medical Equipment"
      ),
      price: Number(row.price ?? 0),
      city: String(row.city ?? ""),
      condition: String(row.condition ?? ""),
      brand: String(row.brand ?? ""),
      model: String(row.model ?? ""),
      status: String(row.status ?? "active"),
      imageUrl: String(
        images[0]?.image_url ?? ""
      ),
    };
  });
}
export async function reorderListingImages(
  session: AuthSession,
  listingId: string,
  images: EditableListingImage[]
) {
  requireUserSession(session);

  for (let index = 0; index < images.length; index++) {
    await supabaseFetch(
      `/rest/v1/listing_images?id=eq.${encodeURIComponent(
        images[index].id
      )}&listing_id=eq.${encodeURIComponent(listingId)}`,
      session,
      {
        method: "PATCH",
        headers: {
          Prefer: "return=minimal",
        },
        body: JSON.stringify({
          sort_order: index,
        }),
      }
    );
  }
}
export async function renewListing(
  session: AuthSession,
  listingId: string
) {
  requireUserSession(session);

  const userId = session.user!.id;

  const expiresAt = new Date();
  expiresAt.setDate(expiresAt.getDate() + 60);

  await supabaseFetch(
    `/rest/v1/listings?id=eq.${encodeURIComponent(
      listingId
    )}&seller_id=eq.${encodeURIComponent(userId)}`,
    session,
    {
      method: "PATCH",
      headers: {
        Prefer: "return=minimal",
      },
      body: JSON.stringify({
        expires_at: expiresAt.toISOString(),
        status: "active",
      }),
    }
  );
}
export type ListingAnalytics = {
  listingId: string;
  views: number;
  favorites: number;
};
export async function recordListingView(
  listingId: string,
  session?: AuthSession
) {
  if (!listingId) return;

  const storageKey = `medicalequipes-view-${listingId}`;
  const now = Date.now();
  const thirtyMinutes = 30 * 60 * 1000;

  try {
    const lastViewed = window.localStorage.getItem(
      storageKey
    );

    if (
      lastViewed &&
      now - Number(lastViewed) < thirtyMinutes
    ) {
      return;
    }
  } catch {
    // Continue recording if localStorage is unavailable.
  }

  await supabaseFetch(
    "/rest/v1/listing_views",
    session,
    {
      method: "POST",
      headers: {
        Prefer: "return=minimal",
      },
      body: JSON.stringify({
        listing_id: listingId,
        viewer_id: session?.user?.id ?? null,
      }),
    }
  );

  try {
    window.localStorage.setItem(
      storageKey,
      String(now)
    );
  } catch {
    // View was recorded even if localStorage cannot be saved.
  }
}
export async function getSellerListingAnalytics(
  session: AuthSession
): Promise<ListingAnalytics[]> {
  requireUserSession(session);

  const userId = session.user!.id;

  const sellerListings = await supabaseFetch<
    Array<{ id: string }>
  >(
    `/rest/v1/listings?select=id&seller_id=eq.${encodeURIComponent(
      userId
    )}`,
    session
  );

  if (sellerListings.length === 0) {
    return [];
  }

  const analytics = await Promise.all(
    sellerListings.map(async (listing) => {
      const listingId = listing.id;

      const [views, favorites] = await Promise.all([
        supabaseFetch<Array<{ id: string }>>(
          `/rest/v1/listing_views?select=id&listing_id=eq.${encodeURIComponent(
            listingId
          )}`,
          session
        ),

        supabaseFetch<Array<{ listing_id: string }>>(
          `/rest/v1/favorites?select=listing_id&listing_id=eq.${encodeURIComponent(
            listingId
          )}`,
          session
        ),
      ]);

      return {
        listingId,
        views: views.length,
        favorites: favorites.length,
      };
    })
  );

  return analytics;
}
export async function submitListingReport(
  session: AuthSession,
  listingId: string,
  reason: string,
  description: string
) {
  requireUserSession(session);

  const reporterId = session.user!.id;

  if (!listingId) {
    throw new Error("Listing ID is required.");
  }

  if (!reason.trim()) {
    throw new Error("Please select a report reason.");
  }

  await supabaseFetch(
    "/rest/v1/reports",
    session,
    {
      method: "POST",
      headers: {
        Prefer: "return=minimal",
      },
      body: JSON.stringify({
        reporter_id: reporterId,
        target_type: "listing",
        target_id: listingId,
        reason: reason.trim(),
        description: description.trim() || null,
        status: "pending",
      }),
    }
  );
}

