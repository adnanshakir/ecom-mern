"use client";

import { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { toast } from "sonner";
import {
  getNotifications,
  createNotification,
  getAudienceCount,
  resolveNotificationImage,
  cancelNotification,
  endTicker,
  deleteNotification,
  clearFinishedNotifications,
  getTemplates,
  createTemplate,
  updateTemplate,
  deleteTemplate,
} from "@/services/admin/notifications";
import { getProducts } from "@/services/admin/products";
import { getCategories } from "@/services/admin/categories";
import {
  AUTO_VARS,
  AUTO_VAR_SAMPLES,
  PERSONAL_IMAGE_SEGMENTS,
  describeFailedDelivery,
  extractVars,
  fillTpl,
  hasAutoPlaceholders,
  hasNonAutoPlaceholders,
  hasMalformedPlaceholders,
  isValidDestinationLink,
  isValidHttpsUrl,
  sanitizeVarValue,
  validateVarValue,
} from "@/lib/notificationTpl";
import { useConfirm } from "@/hooks/shared/useConfirm";

export function useNotifications() {
  const [activeTab, setActiveTab] = useState("send");

  // Confirm dialog hook
  const { confirmState, requestConfirm, handleConfirm, handleCancel } = useConfirm();

  // ---------------- TEMPLATES LIST (Shared) ----------------
  const [templates, setTemplates] = useState([]);
  const [templatesLoading, setTemplatesLoading] = useState(false);
  const [templatesError, setTemplatesError] = useState("");

  // ---------------- WIZARD STATE (Send Tab) ----------------
  const [step, setStep] = useState(1); // 1 | 2 | 3
  const [template, setTemplate] = useState(null); // null = Write your own
  const [vars, setVars] = useState({}); // { [varName]: value }
  const [touchedVars, setTouchedVars] = useState({}); // { [varName]: boolean }
  const [titleTpl, setTitleTpl] = useState("");
  const [bodyTpl, setBodyTpl] = useState("");
  const [editText, setEditText] = useState(false);
  const [showMore, setShowMore] = useState(false);

  const [imageMode, setImageMode] = useState("none"); // "auto" | "custom" | "none"
  const [imageUrl, setImageUrl] = useState("");
  const [autoImageState, setAutoImageState] = useState({ link: "", url: "" });

  // Open Screen & Destination Link State
  const [openScreen, setOpenScreenState] = useState("home"); // "home" | "product" | "category" | "orders" | "custom"
  const [customLink, setCustomLink] = useState("");

  // Product picker state
  const [productSearch, setProductSearch] = useState("");
  const [productResults, setProductResults] = useState([]);
  const [productLoading, setProductLoading] = useState(false);
  const [selectedProduct, setSelectedProduct] = useState(null); // { _id, name, slug }

  // Category picker state
  const [categorySearch, setCategorySearch] = useState("");
  const [allCategories, setAllCategories] = useState([]);
  const [categoryLoading, setCategoryLoading] = useState(false);
  const [selectedCategory, setSelectedCategory] = useState(null); // { _id, name, slug }

  // Step 3 Audience, Channel & Timing
  const [audienceType, setAudienceTypeState] = useState("all"); // "all" | "segment"
  const [segment, setSegment] = useState("cart");
  const [audienceCategorySearch, setAudienceCategorySearch] = useState("");
  const [selectedAudienceCategory, setSelectedAudienceCategory] = useState(null);
  const [audienceCount, setAudienceCount] = useState(null);
  const [audienceCountLoading, setAudienceCountLoading] = useState(false);
  const [audienceCountError, setAudienceCountError] = useState("");
  const [audienceCountRetryKey, setAudienceCountRetryKey] = useState(0);
  const [personalImage, setPersonalImage] = useState(true);

  const [channel, setChannel] = useState("both"); // "both" | "app" | "web"
  const [tickerDurationHours, setTickerDurationHours] = useState(24);
  const [sendMode, setSendMode] = useState("now"); // "now" | "schedule"
  const [scheduledAt, setScheduledAt] = useState("");
  const [sendLoading, setSendLoading] = useState(false);
  const [sendError, setSendError] = useState("");
  const [retryWarning, setRetryWarning] = useState("");

  const categoryId = selectedAudienceCategory?._id || "";

  // ---------------- TEMPLATES TAB STATE ----------------
  const [templateDialogOpen, setTemplateDialogOpen] = useState(false);
  const [editingTemplate, setEditingTemplate] = useState(null);
  const [activeTemplateField, setActiveTemplateField] = useState("titleTpl");
  const [templateFormData, setTemplateFormData] = useState({
    name: "",
    type: "custom",
    channel: "both",
    titleTpl: "",
    bodyTpl: "",
  });
  const [templateSubmitting, setTemplateSubmitting] = useState(false);
  const [templateFormError, setTemplateFormError] = useState("");
  const [pendingTemplateIds, setPendingTemplateIds] = useState([]);
  const pendingTemplateIdsRef = useRef(new Set());

  // ---------------- HISTORY TAB STATE ----------------
  const [notifications, setNotifications] = useState([]);
  const [notificationsLoading, setNotificationsLoading] = useState(false);
  const [notificationsError, setNotificationsError] = useState("");
  const [historyStatusFilter, setHistoryStatusFilter] = useState("all");
  const [historyPage, setHistoryPage] = useState(1);
  const [historyPagination, setHistoryPagination] = useState({ total: 0, page: 1, pages: 1 });
  const [finishedCount, setFinishedCount] = useState(0);
  const historyReqSeqRef = useRef(0);

  // ---------------- FETCH TEMPLATES ----------------
  const loadTemplates = useCallback(async () => {
    setTemplatesLoading(true);
    setTemplatesError("");
    try {
      const res = await getTemplates();
      setTemplates(res.data.templates || []);
    } catch (err) {
      setTemplatesError(err.response?.data?.message || "Failed to load templates");
    } finally {
      setTemplatesLoading(false);
    }
  }, []);

  // ---------------- FETCH NOTIFICATIONS ----------------
  const loadNotifications = useCallback(
    async (overrides = {}) => {
      const seq = ++historyReqSeqRef.current;
      if (!overrides.silent) {
        setNotificationsLoading(true);
      }
      setNotificationsError("");
      try {
        const page = overrides.page !== undefined ? overrides.page : historyPage;
        const status = overrides.status !== undefined ? overrides.status : historyStatusFilter;
        const params = {
          page,
          limit: 10,
        };
        if (status !== "all") {
          params.status = status;
        }
        const res = await getNotifications(params);
        if (seq === historyReqSeqRef.current) {
          const items = res.data.notifications || [];
          const total = res.data.total || 0;
          const resolvedPage = res.data.page || 1;
          const pages = res.data.pages || 1;
          if (resolvedPage > 1 && items.length === 0) {
            setHistoryPage(total > 0 ? Math.min(resolvedPage - 1, pages) : 1);
          }
          setNotifications(items);
          setHistoryPagination({
            total,
            page: resolvedPage,
            pages,
          });
          setFinishedCount(
            typeof res.data.finishedCount === "number"
              ? res.data.finishedCount
              : items.filter((n) => ["sent", "failed", "cancelled"].includes(n.status)).length
          );
        }
      } catch (err) {
        if (seq === historyReqSeqRef.current) {
          setNotificationsError(
            err.response?.data?.message || "Failed to load notifications history"
          );
        }
      } finally {
        if (seq === historyReqSeqRef.current) {
          setNotificationsLoading(false);
        }
      }
    },
    [historyPage, historyStatusFilter]
  );

  useEffect(() => {
    const timer = setTimeout(loadTemplates, 0);
    return () => clearTimeout(timer);
  }, [loadTemplates]);

  // Load notifications when entering history tab or when filter/page changes
  useEffect(() => {
    if (activeTab !== "history") return;

    const timer = setTimeout(() => {
      loadNotifications();
    }, 0);

    return () => clearTimeout(timer);
  }, [activeTab, loadNotifications]);

  // Check if any notifications are currently scheduled, sending, or live-ticker
  const hasActiveRows = useMemo(() => {
    return notifications.some(
      (n) => n.status === "scheduled" || n.status === "sending" || Boolean(n.isTickerLive)
    );
  }, [notifications]);

  // 5s silent polling for scheduled/sending rows while on history tab
  useEffect(() => {
    if (activeTab !== "history" || !hasActiveRows) return;

    const intervalId = setInterval(() => {
      loadNotifications({ silent: true });
    }, 5000);

    return () => clearInterval(intervalId);
  }, [activeTab, hasActiveRows, loadNotifications]);

  // Product search effect when openScreen === "product"
  useEffect(() => {
    if (openScreen !== "product") return;
    let alive = true;
    const timer = setTimeout(() => {
      setProductLoading(true);
      getProducts({ search: productSearch || undefined, limit: 10, page: 1 })
        .then((res) => {
          if (alive) setProductResults(res.data.data || []);
        })
        .catch(() => {})
        .finally(() => {
          if (alive) setProductLoading(false);
        });
    }, 250);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [openScreen, productSearch]);

  // Category load effect when openScreen === "category" or segment === "category"
  useEffect(() => {
    const needsCategories =
      openScreen === "category" || (audienceType === "segment" && segment === "category");
    if (!needsCategories) return;
    let alive = true;
    if (allCategories.length === 0) {
      const timer = setTimeout(() => {
        setCategoryLoading(true);
        getCategories()
          .then((res) => {
            if (alive) setAllCategories(res.data.data || []);
          })
          .catch(() => {})
          .finally(() => {
            if (alive) setCategoryLoading(false);
          });
      }, 0);
      return () => {
        alive = false;
        clearTimeout(timer);
      };
    }
  }, [openScreen, audienceType, segment, allCategories.length]);

  const categoryResults = useMemo(() => {
    if (!categorySearch.trim()) return allCategories.slice(0, 10);
    const q = categorySearch.toLowerCase().trim();
    return allCategories.filter((c) => c.name.toLowerCase().includes(q)).slice(0, 10);
  }, [allCategories, categorySearch]);

  const audienceCategoryResults = useMemo(() => {
    if (!audienceCategorySearch.trim()) return allCategories.slice(0, 10);
    const q = audienceCategorySearch.toLowerCase().trim();
    return allCategories.filter((c) => c.name.toLowerCase().includes(q)).slice(0, 10);
  }, [allCategories, audienceCategorySearch]);

  const setAudienceType = (nextType) => {
    if (nextType === audienceType) return;
    setAudienceTypeState(nextType);
    setAudienceCount(null);
    setAudienceCountError("");
    setSendError("");
    if (nextType === "segment") {
      setChannel("app");
    } else {
      setChannel(template?.channel || "both");
    }
  };

  const handleSegmentChange = (nextSegment) => {
    if (nextSegment === segment) return;
    setSegment(nextSegment);
    setAudienceCount(null);
    setAudienceCountError("");
  };

  const handleSelectedAudienceCategoryChange = (nextCat) => {
    setSelectedAudienceCategory(nextCat);
    setAudienceCount(null);
    setAudienceCountError("");
  };

  const retryAudienceCount = useCallback(() => {
    setAudienceCountError("");
    setAudienceCountRetryKey((k) => k + 1);
  }, []);

  // Debounced live audience count (400ms)
  useEffect(() => {
    if (step !== 3 || audienceType !== "segment" || !segment) {
      return;
    }
    if (segment === "category" && !categoryId) {
      return;
    }
    let alive = true;
    const timer = setTimeout(() => {
      setAudienceCountLoading(true);
      setAudienceCountError("");
      getAudienceCount({
        segment,
        ...(segment === "category" ? { categoryId } : {}),
      })
        .then((res) => {
          if (alive) {
            setAudienceCount(res.data);
            setAudienceCountError("");
          }
        })
        .catch((err) => {
          if (alive) {
            setAudienceCount(null);
            setAudienceCountError(
              err.response?.data?.message || "Failed to check matching customers."
            );
          }
        })
        .finally(() => {
          if (alive) setAudienceCountLoading(false);
        });
    }, 400);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [step, audienceType, segment, categoryId, audienceCountRetryKey]);

  // Derived Link String
  const computedLink = useMemo(() => {
    switch (openScreen) {
      case "home":
        return "/";
      case "product":
        return selectedProduct?.slug ? `/product/${selectedProduct.slug}` : "";
      case "category":
        return selectedCategory?.slug ? `/category/${selectedCategory.slug}` : "";
      case "orders":
        return "/account/orders";
      case "custom":
        return customLink.trim();
      default:
        return "/";
    }
  }, [openScreen, selectedProduct, selectedCategory, customLink]);

  const setOpenScreen = (nextScreen) => {
    setOpenScreenState(nextScreen);
    if (nextScreen === "home") {
      setSelectedProduct(null);
      setSelectedCategory(null);
      setCustomLink("");
    }
    const supportsAuto = nextScreen === "product" || nextScreen === "category";
    if (imageMode !== "custom") {
      setImageMode(supportsAuto ? "auto" : "none");
    }
  };

  // Debounced auto-image preview lookup (400ms)
  useEffect(() => {
    const supportsAuto = openScreen === "product" || openScreen === "category";
    if (imageMode !== "auto" || !supportsAuto || !computedLink) {
      return;
    }
    let alive = true;
    const timer = setTimeout(() => {
      resolveNotificationImage({ link: computedLink })
        .then((res) => {
          if (alive) setAutoImageState({ link: computedLink, url: res.data?.imageUrl || "" });
        })
        .catch(() => {
          if (alive) setAutoImageState({ link: computedLink, url: "" });
        });
    }, 400);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [imageMode, openScreen, computedLink]);

  const supportsAutoScreen = openScreen === "product" || openScreen === "category";
  const resolvedAutoImage =
    imageMode === "auto" &&
    supportsAutoScreen &&
    computedLink &&
    autoImageState.link === computedLink
      ? autoImageState.url
      : "";
  const autoImageLoading =
    imageMode === "auto" &&
    supportsAutoScreen &&
    Boolean(computedLink) &&
    autoImageState.link !== computedLink;

  // Non-auto templates for the Send wizard
  const manualTemplates = useMemo(() => {
    return templates.filter((t) => !t.auto);
  }, [templates]);

  // Pick template in Step 1
  const pickTemplate = (t) => {
    setTemplate(t);
    setVars({});
    setTouchedVars({});
    setTitleTpl(t ? t.titleTpl : "");
    setBodyTpl(t ? t.bodyTpl || "" : "");
    setChannel(audienceType === "segment" ? "app" : t ? t.channel || "both" : "both");
    setEditText(!t);
    setStep(2);
    setSendError("");
  };

  // Switch to editing text in Step 2
  const startEditText = () => {
    const currentTitle = fillTpl(titleTpl, vars, "strict");
    const currentBody = fillTpl(bodyTpl, vars, "strict");
    setTitleTpl(currentTitle);
    setBodyTpl(currentBody);
    setVars({});
    setTouchedVars({});
    setEditText(true);
  };

  const handleVarChange = (varName, value) => {
    const sanitized = sanitizeVarValue(varName, value);
    setVars((prev) => ({ ...prev, [varName]: sanitized }));
    setTouchedVars((prev) => (prev[varName] ? prev : { ...prev, [varName]: true }));
  };

  const handleVarBlur = (varName) => {
    setTouchedVars((prev) => (prev[varName] ? prev : { ...prev, [varName]: true }));
  };

  // Variable names from current title/body templates (excluding auto-filled personal variables)
  const varNames = useMemo(() => {
    return extractVars(titleTpl, bodyTpl).filter((k) => !AUTO_VARS.includes(k));
  }, [titleTpl, bodyTpl]);

  // Final strings for sending & validation
  const finalTitle = useMemo(() => {
    return fillTpl(titleTpl, vars, "strict");
  }, [titleTpl, vars]);

  const finalBody = useMemo(() => {
    return fillTpl(bodyTpl, vars, "strict");
  }, [bodyTpl, vars]);

  // Preview strings (auto variables shown as sample values; manual unfilled variables shown as [Label])
  const previewTitle = useMemo(() => {
    return fillTpl(titleTpl, { ...AUTO_VAR_SAMPLES, ...vars }, "label");
  }, [titleTpl, vars]);

  const previewBody = useMemo(() => {
    return fillTpl(bodyTpl, { ...AUTO_VAR_SAMPLES, ...vars }, "label");
  }, [bodyTpl, vars]);

  // Min datetime-local string (now + 1 min), initialized via effect
  const [minScheduledAt, setMinScheduledAt] = useState("");
  useEffect(() => {
    const d = new Date(Date.now() + 60000);
    const pad = (n) => String(n).padStart(2, "0");
    const formatted = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
    const timer = setTimeout(() => setMinScheduledAt(formatted), 0);
    return () => clearTimeout(timer);
  }, []);

  // Validation
  const varErrors = useMemo(() => {
    const errors = {};
    for (const k of varNames) {
      const val = vars?.[k] ?? "";
      const err = validateVarValue(k, val);
      if (err && (String(val).length > 0 || touchedVars[k])) {
        errors[k] = err;
      }
    }
    return errors;
  }, [varNames, vars, touchedVars]);

  const varsFilled = useMemo(() => {
    return varNames.every((k) => validateVarValue(k, vars?.[k]) === "");
  }, [varNames, vars]);

  const placeholdersRemaining = hasNonAutoPlaceholders(finalTitle, finalBody);
  const hasAutoPlaceholdersInMsg = hasAutoPlaceholders(finalTitle, finalBody);
  const isTitleEmpty = !finalTitle.trim();
  const isTitleTooLong = finalTitle.length > 65;
  const isBodyTooLong = finalBody.length > 240;
  const isImageUrlInvalid =
    imageMode === "custom" && Boolean(imageUrl.trim()) && !isValidHttpsUrl(imageUrl);
  const isCustomLinkInvalid =
    openScreen === "custom" && Boolean(customLink.trim()) && !isValidDestinationLink(customLink);
  const hideImageControl =
    audienceType === "segment" && PERSONAL_IMAGE_SEGMENTS.includes(segment) && personalImage;
  const previewImageUrl =
    imageMode === "custom" ? imageUrl.trim() : imageMode === "auto" ? resolvedAutoImage : "";
  const showNoAutoPhoto =
    imageMode === "auto" &&
    (openScreen === "product" || openScreen === "category") &&
    Boolean(computedLink) &&
    !autoImageLoading &&
    !resolvedAutoImage;
  const isScheduleInvalid =
    sendMode === "schedule" &&
    (!scheduledAt || (minScheduledAt ? scheduledAt < minScheduledAt : false));
  const isScreenSelectionIncomplete =
    (openScreen === "product" && !selectedProduct?.slug) ||
    (openScreen === "category" && !selectedCategory?.slug);

  const canNext2 =
    varsFilled &&
    !isTitleEmpty &&
    !isTitleTooLong &&
    !isBodyTooLong &&
    !placeholdersRemaining &&
    !isImageUrlInvalid &&
    !isCustomLinkInvalid &&
    !isScreenSelectionIncomplete;

  const isAudienceInvalid =
    audienceType === "segment"
      ? (segment === "category" && !categoryId) ||
        audienceCountLoading ||
        Boolean(audienceCountError) ||
        !audienceCount ||
        audienceCount.withApp === 0
      : hasAutoPlaceholdersInMsg;

  const canSubmitSend = canNext2 && !isScheduleInvalid && !isAudienceInvalid;

  // ---------------- SEND SUBMISSION ----------------
  const sendNotification = async () => {
    setSendLoading(true);
    setSendError("");
    try {
      const isSegment = audienceType === "segment";
      const isPersonalControlled =
        isSegment && PERSONAL_IMAGE_SEGMENTS.includes(segment) && personalImage;
      const payload = {
        title: finalTitle.trim(),
        body: finalBody.trim(),
        type: template?.type || "custom",
        channel: isSegment ? "app" : channel,
        link: computedLink,
        imageUrl: isPersonalControlled ? "" : imageMode === "custom" ? imageUrl.trim() : "",
        autoImage: isPersonalControlled ? false : imageMode === "auto",
        tickerDurationHours: Number(tickerDurationHours) || 24,
        sendNow: sendMode === "now",
        scheduledAt: sendMode === "schedule" ? new Date(scheduledAt).toISOString() : undefined,
        audience: isSegment
          ? {
              type: "segment",
              segment,
              ...(segment === "category" ? { categoryId } : {}),
            }
          : { type: "all" },
        personalImage:
          isSegment && PERSONAL_IMAGE_SEGMENTS.includes(segment) ? personalImage : false,
      };

      const { data } = await createNotification(payload);
      const notification = data.notification;
      if (notification?.status === "failed") {
        const warning = describeFailedDelivery(notification);
        setRetryWarning(warning);
        setSendError(warning);
        return;
      }
      setRetryWarning("");
      if (notification?.status === "sending") toast.info("Notification is being sent");
      else if (notification?.status === "scheduled") toast.success("Notification scheduled");
      else toast.success("Notification sent");

      // Reset wizard to Step 1
      setStep(1);
      setTemplate(null);
      setVars({});
      setTouchedVars({});
      setTitleTpl("");
      setBodyTpl("");
      setEditText(false);
      setShowMore(false);
      setImageMode("none");
      setImageUrl("");
      setAutoImageState({ link: "", url: "" });
      setOpenScreenState("home");
      setSelectedProduct(null);
      setSelectedCategory(null);
      setCustomLink("");
      setAudienceTypeState("all");
      setSegment("cart");
      setAudienceCategorySearch("");
      setSelectedAudienceCategory(null);
      setAudienceCount(null);
      setAudienceCountError("");
      setPersonalImage(true);
      setChannel("both");
      setTickerDurationHours(24);
      setSendMode("now");
      setScheduledAt("");

      // Switch to History tab and reload
      setActiveTab("history");
      setHistoryPage(1);
      loadNotifications({ page: 1 });
    } catch (err) {
      if (!err.response || err.response.status >= 500) {
        setRetryWarning("The previous submission's delivery could not be confirmed.");
      }
      setSendError(err.response?.data?.message || "Failed to process notification");
      toast.error(err.response?.data?.message || "Failed to process notification");
    } finally {
      setSendLoading(false);
    }
  };

  const submitSend = () => {
    if (!canSubmitSend || sendLoading) return;
    if (retryWarning) {
      requestConfirm({
        title: "Resend to the selected audience?",
        description: `${retryWarning} Resending may duplicate notifications already received.`,
        confirmLabel: "Resend",
        destructive: false,
        onConfirm: sendNotification,
      });
      return;
    }
    return sendNotification();
  };

  // ---------------- TEMPLATE CRUD ----------------
  const openCreateTemplateDialog = () => {
    setEditingTemplate(null);
    setActiveTemplateField("titleTpl");
    setTemplateFormData({
      name: "",
      type: "custom",
      channel: "both",
      titleTpl: "",
      bodyTpl: "",
    });
    setTemplateFormError("");
    setTemplateDialogOpen(true);
  };

  const openEditTemplateDialog = (tpl) => {
    setEditingTemplate(tpl);
    setActiveTemplateField("titleTpl");
    setTemplateFormData({
      name: tpl.name,
      type: tpl.type || "custom",
      channel: tpl.channel || "both",
      titleTpl: tpl.titleTpl,
      bodyTpl: tpl.bodyTpl || "",
    });
    setTemplateFormError("");
    setTemplateDialogOpen(true);
  };

  const closeTemplateDialog = () => {
    setTemplateDialogOpen(false);
    setEditingTemplate(null);
    setTemplateFormError("");
  };

  const insertVariableInTemplateForm = (varName) => {
    const placeholder = `{{${varName}}}`;
    setTemplateFormData((prev) => {
      const field = activeTemplateField === "bodyTpl" ? "bodyTpl" : "titleTpl";
      const currentVal = prev[field] || "";
      const separator = currentVal && !currentVal.endsWith(" ") ? " " : "";
      return {
        ...prev,
        [field]: `${currentVal}${separator}${placeholder}`,
      };
    });
  };

  const submitTemplate = async () => {
    const trimmedName = templateFormData.name.trim();
    const trimmedTitle = templateFormData.titleTpl.trim();
    const trimmedBody = (templateFormData.bodyTpl || "").trim();
    if (!trimmedName || !trimmedTitle) {
      setTemplateFormError("Name and Title Template are required");
      return;
    }
    if (trimmedName.length > 60) {
      setTemplateFormError("Template name cannot exceed 60 characters");
      return;
    }
    if (trimmedTitle.length > 120) {
      setTemplateFormError("Title template cannot exceed 120 characters");
      return;
    }
    if (trimmedBody.length > 300) {
      setTemplateFormError("Body template cannot exceed 300 characters");
      return;
    }
    if (hasMalformedPlaceholders(trimmedTitle, trimmedBody)) {
      setTemplateFormError(
        "Placeholders must be written like {{discount}} using letters, numbers, or underscores only"
      );
      return;
    }
    setTemplateSubmitting(true);
    setTemplateFormError("");
    try {
      if (editingTemplate) {
        await updateTemplate(editingTemplate._id, templateFormData);
        toast.success("Template updated successfully");
      } else {
        await createTemplate(templateFormData);
        toast.success("Template created successfully");
      }
      closeTemplateDialog();
      loadTemplates();
    } catch (err) {
      setTemplateFormError(err.response?.data?.message || "Failed to save template");
      toast.error(err.response?.data?.message || "Failed to save template");
    } finally {
      setTemplateSubmitting(false);
    }
  };

  const toggleTemplateEnabled = async (tpl, enabled) => {
    const id = tpl._id;
    if (pendingTemplateIdsRef.current.has(id)) return;
    pendingTemplateIdsRef.current.add(id);
    setPendingTemplateIds((prev) => (prev.includes(id) ? prev : [...prev, id]));

    const previousEnabled = tpl.enabled;
    setTemplates((prev) => prev.map((t) => (t._id === id ? { ...t, enabled } : t)));
    try {
      await updateTemplate(id, { enabled });
      toast.success(enabled ? `${tpl.name} enabled` : `${tpl.name} disabled`);
    } catch (err) {
      setTemplates((prev) =>
        prev.map((t) => (t._id === id ? { ...t, enabled: previousEnabled } : t))
      );
      toast.error(err.response?.data?.message || "Failed to update template");
    } finally {
      pendingTemplateIdsRef.current.delete(id);
      setPendingTemplateIds((prev) => prev.filter((item) => item !== id));
    }
  };

  const removeTemplate = (tpl) => {
    if (tpl.isSystem) return;
    requestConfirm({
      title: "Delete template?",
      description: `This will permanently delete the "${tpl.name}" template.`,
      confirmLabel: "Delete",
      destructive: true,
      onConfirm: async () => {
        try {
          await deleteTemplate(tpl._id);
          toast.success("Template deleted");
          loadTemplates();
        } catch (err) {
          toast.error(err.response?.data?.message || "Failed to delete template");
        }
      },
    });
  };

  // ---------------- HISTORY ACTIONS ----------------
  const cancelScheduledNotification = (n) => {
    requestConfirm({
      title: "Cancel scheduled notification?",
      description: `Are you sure you want to cancel "${n.title}"?`,
      confirmLabel: "Cancel Notification",
      destructive: true,
      onConfirm: async () => {
        try {
          await cancelNotification(n._id);
          toast.success("Notification cancelled");
          loadNotifications();
        } catch (err) {
          toast.error(err.response?.data?.message || "Failed to cancel notification");
        }
      },
    });
  };

  const endTickerNotification = (n) => {
    requestConfirm({
      title: "End website ticker bar?",
      description: `This will immediately remove "${n.title}" from the storefront ticker.`,
      confirmLabel: "End Ticker",
      destructive: false,
      onConfirm: async () => {
        try {
          await endTicker(n._id);
          toast.success("Website ticker bar ended");
          loadNotifications();
        } catch (err) {
          toast.error(err.response?.data?.message || "Failed to end ticker");
        }
      },
    });
  };

  const hasFinishedNotifications =
    finishedCount > 0 ||
    notifications.some((n) => ["sent", "failed", "cancelled"].includes(n.status));

  const deleteHistoryNotification = (n) => {
    if (!["sent", "failed", "cancelled"].includes(n.status)) return;
    const liveTickerNotice = n.isTickerLive
      ? " This will also remove its live message from the website ticker bar."
      : "";
    requestConfirm({
      title: "Delete notification?",
      description: `Delete this notification? This cannot be undone.${liveTickerNotice}`,
      confirmLabel: "Delete",
      destructive: true,
      onConfirm: async () => {
        try {
          await deleteNotification(n._id);
          toast.success("Notification deleted");
          const nextPage =
            historyPage > 1 && notifications.length <= 1 ? historyPage - 1 : historyPage;
          if (nextPage !== historyPage) {
            setHistoryPage(nextPage);
          } else {
            await loadNotifications({ page: nextPage });
          }
        } catch (err) {
          toast.error(err.response?.data?.message || "Failed to delete notification");
        }
      },
    });
  };

  const clearFinishedHistory = () => {
    if (!hasFinishedNotifications) return;
    const removeCount =
      finishedCount > 0
        ? finishedCount
        : notifications.filter((n) => ["sent", "failed", "cancelled"].includes(n.status)).length;
    requestConfirm({
      title: "Clear notification history?",
      description: `This will permanently remove ${removeCount} finished notification${removeCount === 1 ? "" : "s"}. Scheduled and sending notifications are kept, and any live website bar message will disappear.`,
      confirmLabel: "Clear history",
      destructive: true,
      onConfirm: async () => {
        try {
          const res = await clearFinishedNotifications();
          const deleted = res.data?.deleted ?? removeCount;
          toast.success(`Cleared ${deleted} notification${deleted === 1 ? "" : "s"} from history`);
          if (historyPage !== 1) {
            setHistoryPage(1);
          } else {
            await loadNotifications({ page: 1 });
          }
        } catch (err) {
          toast.error(err.response?.data?.message || "Failed to clear history");
        }
      },
    });
  };

  const reuseNotification = (n) => {
    setRetryWarning(n.status === "failed" ? describeFailedDelivery(n) : "");
    setStep(2);
    setTemplate(null);
    setVars({});
    setTouchedVars({});
    setTitleTpl(n.title || "");
    setBodyTpl(n.body || "");
    setEditText(true);
    setChannel(n.audience?.type === "segment" ? "app" : n.channel || "both");
    setAudienceTypeState(n.audience?.type === "segment" ? "segment" : "all");
    setSegment(n.audience?.segment || "cart");
    setPersonalImage(n.personalImage !== undefined ? Boolean(n.personalImage) : true);
    setSelectedAudienceCategory(null);
    setAudienceCategorySearch("");
    setAudienceCount(null);
    setAudienceCountError("");
    setTickerDurationHours(n.tickerDurationHours || 24);
    setSendMode("now");
    setScheduledAt("");

    // Derive Open screen selection from link prefix
    const rawLink = n.link || "";
    let nextScreen = "home";
    if (!rawLink || rawLink === "/") {
      nextScreen = "home";
      setOpenScreenState("home");
      setSelectedProduct(null);
      setSelectedCategory(null);
      setCustomLink("");
    } else if (/^\/products?\//.test(rawLink)) {
      nextScreen = "product";
      setOpenScreenState("product");
      const slug = rawLink.replace(/^\/products?\//, "");
      setSelectedProduct({ _id: "", name: slug, slug });
      setSelectedCategory(null);
      setCustomLink("");
    } else if (/^\/category\//.test(rawLink)) {
      nextScreen = "category";
      setOpenScreenState("category");
      const slug = rawLink.replace(/^\/category\//, "");
      setSelectedCategory({ _id: "", name: slug, slug });
      setSelectedProduct(null);
      setCustomLink("");
    } else if (rawLink === "/orders" || rawLink === "/order" || rawLink === "/account/orders") {
      nextScreen = "orders";
      setOpenScreenState("orders");
      setSelectedProduct(null);
      setSelectedCategory(null);
      setCustomLink("");
    } else {
      nextScreen = "custom";
      setOpenScreenState("custom");
      setSelectedProduct(null);
      setSelectedCategory(null);
      setCustomLink(rawLink);
    }

    const isAutoScreen = nextScreen === "product" || nextScreen === "category";
    if (n.autoImage === true && isAutoScreen) {
      setImageMode("auto");
      setImageUrl("");
    } else if (n.imageUrl) {
      setImageMode("custom");
      setImageUrl(n.imageUrl);
    } else if (n.autoImage !== false && isAutoScreen) {
      setImageMode("auto");
      setImageUrl("");
    } else {
      setImageMode("none");
      setImageUrl("");
    }
    setShowMore(
      Boolean(n.imageUrl || (rawLink && rawLink !== "/") || (n.autoImage !== false && isAutoScreen))
    );

    setActiveTab("send");
    toast.info("Notification details copied to Send tab");
  };

  return {
    // Tabs
    activeTab,
    setActiveTab,

    // Confirm dialog
    confirmState,
    handleConfirm,
    handleCancel,

    // Wizard / Send Tab
    step,
    setStep,
    template,
    manualTemplates,
    pickTemplate,
    vars,
    setVars,
    varErrors,
    handleVarChange,
    handleVarBlur,
    titleTpl,
    setTitleTpl,
    bodyTpl,
    setBodyTpl,
    finalTitle,
    finalBody,
    previewTitle,
    previewBody,
    varNames,
    editText,
    setEditText,
    startEditText,
    showMore,
    setShowMore,
    imageMode,
    setImageMode,
    imageUrl,
    setImageUrl,
    resolvedAutoImage,
    autoImageLoading,
    hideImageControl,
    previewImageUrl,
    showNoAutoPhoto,
    openScreen,
    setOpenScreen,
    customLink,
    setCustomLink,
    productSearch,
    setProductSearch,
    productResults,
    productLoading,
    selectedProduct,
    setSelectedProduct,
    categorySearch,
    setCategorySearch,
    categoryResults,
    categoryLoading,
    selectedCategory,
    setSelectedCategory,
    computedLink,
    audienceType,
    setAudienceType,
    segment,
    setSegment: handleSegmentChange,
    categoryId,
    audienceCategorySearch,
    setAudienceCategorySearch,
    audienceCategoryResults,
    selectedAudienceCategory,
    setSelectedAudienceCategory: handleSelectedAudienceCategoryChange,
    audienceCount,
    audienceCountLoading,
    audienceCountError,
    retryAudienceCount,
    personalImage,
    setPersonalImage,
    hasAutoPlaceholdersInMsg,
    channel,
    setChannel,
    tickerDurationHours,
    setTickerDurationHours,
    sendMode,
    setSendMode,
    scheduledAt,
    setScheduledAt,
    minScheduledAt,
    placeholdersRemaining,
    isTitleEmpty,
    isTitleTooLong,
    isBodyTooLong,
    isImageUrlInvalid,
    isCustomLinkInvalid,
    isScheduleInvalid,
    isScreenSelectionIncomplete,
    canNext2,
    canSubmitSend,
    sendLoading,
    sendError,
    submitSend,

    // Templates Tab
    templates,
    templatesLoading,
    templatesError,
    templateDialogOpen,
    setTemplateDialogOpen,
    editingTemplate,
    activeTemplateField,
    setActiveTemplateField,
    templateFormData,
    setTemplateFormData,
    insertVariableInTemplateForm,
    templateSubmitting,
    templateFormError,
    openCreateTemplateDialog,
    openEditTemplateDialog,
    closeTemplateDialog,
    submitTemplate,
    toggleTemplateEnabled,
    pendingTemplateIds,
    removeTemplate,

    // History Tab
    notifications,
    notificationsLoading,
    notificationsError,
    historyStatusFilter,
    setHistoryStatusFilter,
    historyPage,
    setHistoryPage,
    historyPagination,
    hasFinishedNotifications,
    loadNotifications,
    cancelScheduledNotification,
    endTickerNotification,
    deleteHistoryNotification,
    clearFinishedHistory,
    reuseNotification,
  };
}
