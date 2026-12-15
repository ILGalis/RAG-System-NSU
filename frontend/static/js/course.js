function getSpaceId() {
    return new URLSearchParams(window.location.search)
        .get("space_id");
}

function getAccessToken() {
    return localStorage.getItem("access_token");
}

function getCurrentUserId() {
    const value = Number(localStorage.getItem("user_id"));

    return Number.isFinite(value) && value > 0
        ? value
        : null;
}

function clearAuthData() {
    for (const key of [
        "access_token",
        "token_type",
        "user_id",
        "user_role",
        "user_email",
        "user_first_name",
        "user_last_name"
    ]) {
        localStorage.removeItem(key);
    }
}

async function readCourseResponse(response) {
    try {
        return await response.json();
    } catch {
        return {};
    }
}

function getCourseErrorMessage(data, fallback) {
    if (data?.error?.message) {
        return data.error.message;
    }

    if (typeof data?.detail === "string") {
        return data.detail;
    }

    if (Array.isArray(data?.detail)) {
        return data.detail
            .map(item => item.msg)
            .filter(Boolean)
            .join(". ") || fallback;
    }

    return fallback;
}

function getAccessLabel(accessMode) {
    if (accessMode === "public") {
        return "Публичный курс";
    }

    if (accessMode === "private") {
        return "Приватный курс";
    }

    return "Тип доступа неизвестен";
}

function getCourseOrigin() {
    const params = new URLSearchParams(window.location.search);
    const origin = params.get("from");

    if (origin === "courses" || origin === "my-courses") {
        return origin;
    }

    try {
        const referrer = new URL(document.referrer);

        if (referrer.origin === window.location.origin) {
            if (referrer.pathname.endsWith("/my-courses.html")) {
                return "my-courses";
            }

            if (referrer.pathname.endsWith("/courses.html")) {
                return "courses";
            }
        }
    } catch {
        return null;
    }

    return null;
}

function updateCourseLinks(spaceId, origin = getCourseOrigin()) {
    const tabs = {
        "chat-tab": "chat.html",
        "materials-tab": "materials.html",
        "members-tab": "members.html"
    };

    for (const [id, path] of Object.entries(tabs)) {
        const tab = document.getElementById(id);

        if (!tab) continue;

        const url = new URL(path, window.location.href);

        url.searchParams.set("space_id", spaceId);

        if (origin) {
            url.searchParams.set("from", origin);
        }

        tab.href = url.href;
    }
}

function updateMembersTab(course) {
    const tabs = document.querySelector(".workspace-tabs");

    if (!tabs) return;

    const owned = getCurrentUserId() !== null &&
        course.owner_id === getCurrentUserId();

    let tab = document.getElementById("members-tab");

    if (!owned) {
        tab?.remove();
        return;
    }

    if (!tab) {
        tab = document.createElement("a");

        tab.id = "members-tab";
        tab.className = "workspace-tab";
        tab.textContent = "Участники";

        tabs.append(tab);
    }

    const active = window.location.pathname
        .endsWith("/members.html");

    tab.classList.toggle("active", active);

    if (active) {
        tab.setAttribute("aria-current", "page");
    } else {
        tab.removeAttribute("aria-current");
    }

    updateCourseLinks(course.id);
}

function updateCourseNavigation(course) {
    const owned = course.owner_id === getCurrentUserId();

    const useMyCourses =
        owned ||
        course.access_mode === "private" ||
        getCourseOrigin() === "my-courses";

    const section = useMyCourses
        ? "my-courses"
        : "courses";

    const backHref = `../${section}.html`;

    const back = document.getElementById("course-back");
    const label = document.getElementById("course-back-label");

    if (back) {
        back.href = backHref;
    }

    if (label) {
        label.textContent = useMyCourses
            ? "Мои курсы"
            : "Все курсы";
    }

    document.querySelectorAll(".sidebar-nav .sidebar-link")
        .forEach(link => {
            const active =
                link.getAttribute("href") === backHref;

            link.classList.toggle("active", active);

            if (active) {
                link.setAttribute("aria-current", "location");
            } else {
                link.removeAttribute("aria-current");
            }
        });

    updateCourseLinks(course.id, section);
}

function renderCourseInfo(course) {
    const title = document.getElementById("course-title");
    const access = document.getElementById("course-access");
    const faculty = document.getElementById("course-faculty");

    const separator = document.getElementById(
        "course-meta-separator"
    );

    if (title) {
        title.textContent = course.name;
    }

    if (access) {
        access.textContent = getAccessLabel(course.access_mode);
    }

    const facultyName = typeof course.faculty === "string"
        ? course.faculty.trim()
        : "";

    if (faculty) {
        faculty.textContent = facultyName;
        faculty.hidden = !facultyName;
    }

    if (separator) {
        separator.hidden = !facultyName;
    }

    updateMembersTab(course);
    updateCourseNavigation(course);

    document.title = `${course.name} — NSU RAG`;
}

async function loadCourse() {
    const spaceId = getSpaceId();
    const token = getAccessToken();

    const title = document.getElementById("course-title");
    const error = document.getElementById("course-error");

    if (!token) {
        window.location.replace("../login.html");
        return;
    }

    if (!spaceId) {
        if (title) {
            title.textContent = "Курс не выбран";
        }

        if (error) {
            error.textContent = "Откройте курс из списка курсов.";
        }

        return;
    }

    updateCourseLinks(spaceId);

    try {
        const response = await fetch(
            `/spaces/${encodeURIComponent(spaceId)}`,
            {
                cache: "no-store",
                headers: {
                    Authorization: `Bearer ${token}`
                }
            }
        );

        if (response.status === 401) {
            clearAuthData();
            window.location.replace("../login.html");
            return;
        }

        const data = await readCourseResponse(response);

        if (!response.ok) {
            throw new Error(
                getCourseErrorMessage(
                    data,
                    "Не удалось открыть курс."
                )
            );
        }

        if (
            data?.id == null ||
            typeof data.name !== "string"
        ) {
            throw new Error(
                "Сервер вернул некорректные данные о курсе."
            );
        }

        if (error) {
            error.textContent = "";
        }

        renderCourseInfo(data);

        document.dispatchEvent(
            new CustomEvent("course:loaded", {
                detail: data
            })
        );

    } catch (exception) {
        if (title) {
            title.textContent = "Курс";
        }

        if (error) {
            error.textContent = exception instanceof TypeError
                ? "Не удалось подключиться к серверу."
                : exception.message;
        }
    }
}

document.addEventListener("DOMContentLoaded", loadCourse);
