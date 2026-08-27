// ==UserScript==
// @name         Copy & Offset Assignment Dates
// @namespace    https://github.com/CUBoulder-OIT
// @description  Copy assignment dates with offset, including differentiated dates and optional Available From/Until dates. Optionally schedule New Quiz result release on the destination.
// @include      /^https:\/\/canvas\..*\.edu\/courses\/.*\/(assignments|quizzes)\/.*/
// @include      /^https:\/\/.*\.instructure\.com\/courses\/.*\/(assignments|quizzes)\/.*\//
// @require      https://cdn.jsdelivr.net/npm/moment@2.30.1/min/moment.min.js
// @require      https://cdn.jsdelivr.net/npm/moment-timezone@0.6.3/builds/moment-timezone-with-data.min.js
// @grant        none
// @run-at       document-idle
// @version      4.4.0
// ==/UserScript==

/* globals moment */

(function () {
    'use strict';

    // ============================================================
    // HTML utilities
    // ============================================================

    function escapeHtml(value) {
        return String(value ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#039;');
    }

    function showMessage(message) {
        let box = document.getElementById('caod_message');

        if (!box) {
            box = document.createElement('div');
            box.id = 'caod_message';

            Object.assign(box.style, {
                position: 'fixed',
                top: '80px',
                right: '25px',
                zIndex: '999999',
                maxWidth: '450px',
                padding: '16px 20px',
                background: '#ffffff',
                color: '#222222',
                border: '1px solid #999999',
                borderRadius: '6px',
                boxShadow: '0 4px 16px rgba(0,0,0,0.25)',
                fontSize: '15px',
                lineHeight: '1.4'
            });

            document.body.appendChild(box);
        }

        box.innerHTML = message;
        box.style.display = 'block';
    }

    function hideMessage() {
        const box = document.getElementById('caod_message');

        if (box) {
            box.style.display = 'none';
        }
    }

    // ============================================================
    // Canvas CSRF protection
    // ============================================================

    function getCanvasCsrfToken() {
        const match = document.cookie.match(
            /(?:^|;\s*)_csrf_token=([^;]+)/
        );

        if (!match) {
            throw new Error(
                'Could not find Canvas _csrf_token cookie on this page.'
            );
        }

        return decodeURIComponent(match[1]);
    }

    // ============================================================
    // Canvas API helpers
    // ============================================================

    async function canvasFetch(url, options = {}) {
        const headers = new Headers(options.headers || {});

        if (
            options.method &&
            options.method.toUpperCase() !== 'GET'
        ) {
            headers.set(
                'X-CSRF-Token',
                getCanvasCsrfToken()
            );
        }

        headers.set(
            'Accept',
            'application/json'
        );

        const response = await fetch(url, {
            credentials: 'same-origin',
            ...options,
            headers
        });

        if (!response.ok) {
            let details = '';

            try {
                details = await response.text();
            } catch (e) {
                // Ignore inability to read error body.
            }

            throw new Error(
                `Canvas API error ${response.status}: ${response.statusText}` +
                (details ? ` - ${details}` : '')
            );
        }

        return response;
    }

    async function canvasJSON(url, options = {}) {
        const response = await canvasFetch(
            url,
            options
        );

        return response.json();
    }

    // ============================================================
    // URL / page information
    // ============================================================

    function getPageInfo() {
        const path = window.location.pathname;

        /*
         * Ordinary assignment:
         *
         * /courses/123/assignments/456
         *
         * New Quiz builder:
         *
         * /courses/123/assignments/456/build/789
         *
         * Classic Quiz:
         *
         * /courses/123/quizzes/789
         */

        const match = path.match(
            /^\/courses\/(\d+)\/(assignments|quizzes)\/(\d+)/
        );

        if (!match) {
            return null;
        }

        return {
            courseId: match[1],
            pageType: match[2],
            pageId: match[3]
        };
    }

    // ============================================================
    // Load all assignments
    // ============================================================

    async function loadAllAssignments(courseId) {
        const assignments = [];

        let url =
            `/api/v1/courses/${courseId}/assignments` +
            '?per_page=100' +
            '&include[]=overrides' +
            '&override_assignment_dates=false';

        while (url) {
            const response =
                await canvasFetch(url);

            const page =
                await response.json();

            assignments.push(...page);

            url = getNextLink(
                response.headers.get('Link')
            );
        }

        return assignments;
    }

    function getNextLink(linkHeader) {
        if (!linkHeader) {
            return null;
        }

        for (const link of linkHeader.split(',')) {
            const match = link.match(
                /<([^>]+)>;\s*rel="next"/
            );

            if (match) {
                try {
                    const parsed =
                        new URL(match[1]);

                    return (
                        parsed.pathname +
                        parsed.search
                    );
                } catch (e) {
                    return match[1];
                }
            }
        }

        return null;
    }

    // ============================================================
    // Determine source assignment
    // ============================================================

    async function getCurrentAssignment(pageInfo) {

        /*
         * Ordinary Assignment and New Quiz builder pages both use:
         *
         * /courses/<course>/assignments/<assignment>
         *
         * with /build/<quiz> appended for New Quizzes.
         */

        if (
            pageInfo.pageType ===
            'assignments'
        ) {
            return canvasJSON(
                `/api/v1/courses/${pageInfo.courseId}/assignments/${pageInfo.pageId}` +
                '?include[]=overrides&override_assignment_dates=false'
            );
        }

        // Classic Quiz.
        try {
            const quiz = await canvasJSON(
                `/api/v1/courses/${pageInfo.courseId}/quizzes/${pageInfo.pageId}`
            );

            if (!quiz.assignment_id) {
                throw new Error(
                    'Canvas did not provide an assignment ID for this quiz.'
                );
            }

            return canvasJSON(
                `/api/v1/courses/${pageInfo.courseId}/assignments/${quiz.assignment_id}` +
                '?include[]=overrides&override_assignment_dates=false'
            );

        } catch (error) {
            throw new Error(
                'Could not determine the assignment associated with this quiz.'
            );
        }
    }

    // ============================================================
    // Determine whether current page is a New Quiz
    // ============================================================

    function isCurrentPageNewQuiz() {
        return /\/courses\/\d+\/assignments\/\d+\/build\/\d+/.test(
            window.location.pathname
        );
    }

    // ============================================================
    // Determine whether an assignment is a New Quiz
    //
    // Canvas supports new_quizzes=true on the assignments endpoint.
    // We load this list once per course.
    // ============================================================

    let newQuizAssignmentIdsCache = null;
    let newQuizAssignmentIdsCacheCourseId = null;

    async function isDestinationNewQuiz(
        courseId,
        assignmentId
    ) {
        if (
            newQuizAssignmentIdsCache === null ||
            newQuizAssignmentIdsCacheCourseId !== courseId
        ) {
            const newQuizAssignments = [];

            let url =
                `/api/v1/courses/${courseId}/assignments` +
                '?per_page=100' +
                '&new_quizzes=true';

            while (url) {
                const response =
                    await canvasFetch(url);

                const page =
                    await response.json();

                newQuizAssignments.push(...page);

                url = getNextLink(
                    response.headers.get('Link')
                );
            }

            newQuizAssignmentIdsCache =
                new Set(
                    newQuizAssignments.map(
                        assignment =>
                            String(assignment.id)
                    )
                );

            newQuizAssignmentIdsCacheCourseId =
                courseId;

            console.log(
                'CAOD: New Quiz assignment IDs:',
                [...newQuizAssignmentIdsCache]
            );
        }

        return newQuizAssignmentIdsCache.has(
            String(assignmentId)
        );
    }

    // ============================================================
    // Course information
    // ============================================================

    async function loadCourse(courseId) {
        return canvasJSON(
            `/api/v1/courses/${courseId}`
        );
    }

    // ============================================================
    // Date arithmetic
    // ============================================================

    function offsetDate(
        dateString,
        amount,
        units,
        courseTimeZone
    ) {
        if (!dateString) {
            return null;
        }

        if (!courseTimeZone) {
            throw new Error(
                'Canvas did not provide the course timezone.'
            );
        }

        const dt = moment.tz(
            dateString,
            courseTimeZone
        );

        if (!dt.isValid()) {
            throw new Error(
                `Invalid Canvas date: ${dateString}`
            );
        }

        dt.add(
            Number(amount),
            units === 'weeks'
                ? 'weeks'
                : 'days'
        );

        return dt.utc().format();
    }

    // ============================================================
    // Find the latest due date
    // ============================================================

    function getLatestDueDate(
        assignmentData,
        courseTimeZone
    ) {
        let latestDue = null;

        if (assignmentData.due_at) {
            latestDue = moment.tz(
                assignmentData.due_at,
                courseTimeZone
            );
        }

        const overrides =
            assignmentData.overrides || [];

        for (const override of overrides) {

            if (!override.due_at) {
                continue;
            }

            const overrideDue =
                moment.tz(
                    override.due_at,
                    courseTimeZone
                );

            if (
                !latestDue ||
                overrideDue.isAfter(latestDue)
            ) {
                latestDue = overrideDue;
            }
        }

        return latestDue;
    }

    // ============================================================
    // Load assignment date details
    // ============================================================

    async function loadAssignmentDateDetails(
        courseId,
        assignmentId
    ) {
        return canvasJSON(
            `/api/v1/courses/${courseId}/assignments/${assignmentId}/date_details`
        );
    }

    // ============================================================
    // Schedule New Quiz result release
    //
    // Applied to the DESTINATION New Quiz.
    // ============================================================

    async function scheduleQuizResultRelease(
        courseId,
        destinationAssignmentId,
        destinationDates,
        courseData,
        releaseAmount,
        releaseUnits
    ) {
        const timeZone =
            courseData.time_zone;

        const latestDue =
            getLatestDueDate(
                destinationDates,
                timeZone
            );

        if (!latestDue) {
            throw new Error(
                'Cannot schedule quiz result release because ' +
                'the destination New Quiz has no Due Date.'
            );
        }

        const revealAt =
            latestDue
                .clone()
                .add(
                    Number(releaseAmount),
                    releaseUnits
                );

        const revealAtUtc =
            revealAt
                .clone()
                .utc()
                .format();

        console.log(
            'CAOD: Destination latest due date:',
            latestDue.format()
        );

        console.log(
            'CAOD: Result release delay:',
            releaseAmount,
            releaseUnits
        );

        console.log(
            'CAOD: Destination result reveal:',
            revealAt.format()
        );

        const params =
            new URLSearchParams();

        // Restrict result view until release.
        params.set(
            'quiz[quiz_settings][result_view_settings][result_view_restricted]',
            'true'
        );

        // Show points after release.
        params.set(
            'quiz[quiz_settings][result_view_settings][display_points_awarded]',
            'true'
        );

        params.set(
            'quiz[quiz_settings][result_view_settings][display_points_possible]',
            'true'
        );

        // Show items and student responses after release.
        params.set(
            'quiz[quiz_settings][result_view_settings][display_items]',
            'true'
        );

        params.set(
            'quiz[quiz_settings][result_view_settings][display_item_response]',
            'true'
        );

        params.set(
            'quiz[quiz_settings][result_view_settings][display_item_response_qualifier]',
            'always'
        );

        params.set(
            'quiz[quiz_settings][result_view_settings][show_item_responses_at]',
            revealAtUtc
        );

        // Show correctness after release.
        params.set(
            'quiz[quiz_settings][result_view_settings][display_item_response_correctness]',
            'true'
        );

        params.set(
            'quiz[quiz_settings][result_view_settings][display_item_response_correctness_qualifier]',
            'always'
        );

        params.set(
            'quiz[quiz_settings][result_view_settings][show_item_response_correctness_at]',
            revealAtUtc
        );

        // Show correct answers after release.
        params.set(
            'quiz[quiz_settings][result_view_settings][display_item_correct_answer]',
            'true'
        );

        // Show feedback after release.
        params.set(
            'quiz[quiz_settings][result_view_settings][display_item_feedback]',
            'true'
        );

        await canvasFetch(
            `/api/quiz/v1/courses/${courseId}/quizzes/${destinationAssignmentId}`,
            {
                method: 'PATCH',

                headers: {
                    'Content-Type':
                        'application/x-www-form-urlencoded;charset=UTF-8'
                },

                body:
                    params.toString()
            }
        );

        return revealAt;
    }

    // ============================================================
    // Load assignment overrides
    // ============================================================

    async function loadAllOverrides(
        courseId,
        assignmentId
    ) {
        const overrides = [];

        let url =
            `/api/v1/courses/${courseId}/assignments/${assignmentId}/overrides` +
            '?per_page=100';

        while (url) {
            const response =
                await canvasFetch(url);

            const page =
                await response.json();

            overrides.push(...page);

            url = getNextLink(
                response.headers.get('Link')
            );
        }

        return overrides;
    }

    // ============================================================
    // Update destination assignment
    //
    // copyAvailableDates controls whether unlock_at and lock_at
    // are copied. When false, those destination dates are left
    // alone.
    // ============================================================

    async function updateAssignment(
        courseId,
        destinationAssignmentId,
        sourceAssignment,
        offset,
        units,
        courseData,
        copyAvailableDates
    ) {
        const timeZone =
            courseData.time_zone;

        // --------------------------------------------------------
        // 1. Update base / Everyone dates.
        // --------------------------------------------------------

        const baseData = {};

        // Due date is always copied.
        baseData.due_at =
            sourceAssignment.due_at
                ? offsetDate(
                    sourceAssignment.due_at,
                    offset,
                    units,
                    timeZone
                )
                : null;

        // Available From/Until are optional.
        if (copyAvailableDates) {

            baseData.unlock_at =
                sourceAssignment.unlock_at
                    ? offsetDate(
                        sourceAssignment.unlock_at,
                        offset,
                        units,
                        timeZone
                    )
                    : null;

            baseData.lock_at =
                sourceAssignment.lock_at
                    ? offsetDate(
                        sourceAssignment.lock_at,
                        offset,
                        units,
                        timeZone
                    )
                    : null;
        }

        baseData.only_visible_to_overrides =
            Boolean(
                sourceAssignment
                    .only_visible_to_overrides
            );

        await canvasFetch(
            `/api/v1/courses/${courseId}/assignments/${destinationAssignmentId}/date_details`,
            {
                method: 'PUT',

                headers: {
                    'Content-Type':
                        'application/json'
                },

                body:
                    JSON.stringify(baseData)
            }
        );

        // --------------------------------------------------------
        // 2. Load current destination overrides.
        // --------------------------------------------------------

        const destinationOverrides =
            await loadAllOverrides(
                courseId,
                destinationAssignmentId
            );

        // --------------------------------------------------------
        // Find matching destination override.
        // --------------------------------------------------------

        function findMatchingDestinationOverride(
            sourceOverride
        ) {
            if (
                sourceOverride.course_section_id
            ) {
                return destinationOverrides.find(
                    destinationOverride =>
                        String(
                            destinationOverride
                                .course_section_id
                        ) ===
                        String(
                            sourceOverride
                                .course_section_id
                        )
                );
            }

            if (
                sourceOverride.group_id
            ) {
                return destinationOverrides.find(
                    destinationOverride =>
                        String(
                            destinationOverride
                                .group_id
                        ) ===
                        String(
                            sourceOverride.group_id
                        )
                );
            }

            if (
                sourceOverride.student_ids &&
                sourceOverride.student_ids.length
            ) {
                const sourceStudents =
                    sourceOverride.student_ids
                        .map(String)
                        .sort();

                return destinationOverrides.find(
                    destinationOverride => {

                        if (
                            !destinationOverride.student_ids ||
                            !destinationOverride.student_ids.length
                        ) {
                            return false;
                        }

                        const destinationStudents =
                            destinationOverride.student_ids
                                .map(String)
                                .sort();

                        return (
                            JSON.stringify(
                                sourceStudents
                            ) ===
                            JSON.stringify(
                                destinationStudents
                            )
                        );
                    }
                );
            }

            return null;
        }

        const usedDestinationOverrideIds =
            new Set();

        // --------------------------------------------------------
        // 3. Update matching overrides or create missing ones.
        // --------------------------------------------------------

        for (
            const sourceOverride
            of sourceAssignment.overrides || []
        ) {
            const matchingDestination =
                findMatchingDestinationOverride(
                    sourceOverride
                );

            const params =
                new URLSearchParams();

            // Student target.
            if (
                sourceOverride.student_ids &&
                sourceOverride.student_ids.length
            ) {
                for (
                    const studentId
                    of sourceOverride.student_ids
                ) {
                    params.append(
                        'assignment_override[student_ids][]',
                        String(studentId)
                    );
                }

                if (sourceOverride.title) {
                    params.set(
                        'assignment_override[title]',
                        sourceOverride.title
                    );
                }
            }

            // Group target.
            else if (
                sourceOverride.group_id
            ) {
                params.set(
                    'assignment_override[group_id]',
                    String(
                        sourceOverride.group_id
                    )
                );
            }

            // Section target.
            else if (
                sourceOverride.course_section_id
            ) {
                params.set(
                    'assignment_override[course_section_id]',
                    String(
                        sourceOverride
                            .course_section_id
                    )
                );
            }

            // Due date is always copied.
            if (
                sourceOverride.due_at
            ) {
                params.set(
                    'assignment_override[due_at]',
                    offsetDate(
                        sourceOverride.due_at,
                        offset,
                        units,
                        timeZone
                    )
                );
            }

            // Available From/Until are optional.
            //
            // When unchecked, we deliberately omit these
            // parameters so an existing destination override
            // keeps its current values.

            if (
                copyAvailableDates &&
                sourceOverride.unlock_at
            ) {
                params.set(
                    'assignment_override[unlock_at]',
                    offsetDate(
                        sourceOverride.unlock_at,
                        offset,
                        units,
                        timeZone
                    )
                );
            }
            else if (
                copyAvailableDates &&
                !sourceOverride.unlock_at
            ) {
                params.set(
                    'assignment_override[unlock_at]',
                    ''
                );
            }

            if (
                copyAvailableDates &&
                sourceOverride.lock_at
            ) {
                params.set(
                    'assignment_override[lock_at]',
                    offsetDate(
                        sourceOverride.lock_at,
                        offset,
                        units,
                        timeZone
                    )
                );
            }
            else if (
                copyAvailableDates &&
                !sourceOverride.lock_at
            ) {
                params.set(
                    'assignment_override[lock_at]',
                    ''
                );
            }

            // Existing override -> update.
            if (matchingDestination) {

                usedDestinationOverrideIds.add(
                    String(
                        matchingDestination.id
                    )
                );

                await canvasFetch(
                    `/api/v1/courses/${courseId}/assignments/${destinationAssignmentId}/overrides/${matchingDestination.id}`,
                    {
                        method: 'PUT',

                        headers: {
                            'Content-Type':
                                'application/x-www-form-urlencoded;charset=UTF-8'
                        },

                        body:
                            params.toString()
                    }
                );
            }

            // New override -> create.
            else {

                await canvasFetch(
                    `/api/v1/courses/${courseId}/assignments/${destinationAssignmentId}/overrides`,
                    {
                        method: 'POST',

                        headers: {
                            'Content-Type':
                                'application/x-www-form-urlencoded;charset=UTF-8'
                        },

                        body:
                            params.toString()
                    }
                );
            }
        }

        // --------------------------------------------------------
        // 4. Remove destination overrides that aren't on source.
        // --------------------------------------------------------

        for (
            const destinationOverride
            of destinationOverrides
        ) {
            if (
                !usedDestinationOverrideIds.has(
                    String(
                        destinationOverride.id
                    )
                )
            ) {
                await canvasFetch(
                    `/api/v1/courses/${courseId}/assignments/${destinationAssignmentId}/overrides/${destinationOverride.id}`,
                    {
                        method: 'DELETE'
                    }
                );
            }
        }
    }

    // ============================================================
    // Create dialog
    // ============================================================

    function createDialog() {
        let dialog =
            document.getElementById(
                'caod_dialog'
            );

        if (dialog) {
            return dialog;
        }

        dialog =
            document.createElement('div');

        dialog.id =
            'caod_dialog';

        Object.assign(dialog.style, {
            position: 'fixed',
            left: '50%',
            top: '50%',
            transform:
                'translate(-50%, -50%)',
            zIndex: '1000000',
            width:
                'min(500px, calc(100vw - 40px))',
            maxHeight: '85vh',
            overflow: 'auto',
            background: '#ffffff',
            color: '#222222',
            border: '1px solid #777777',
            borderRadius: '8px',
            boxShadow:
                '0 8px 30px rgba(0,0,0,0.3)',
            padding: '22px',
            display: 'none',
            fontFamily:
                'Arial, sans-serif'
        });

        document.body.appendChild(
            dialog
        );

        return dialog;
    }

    function closeDialog() {
        const dialog =
            document.getElementById(
                'caod_dialog'
            );

        if (dialog) {
            dialog.style.display =
                'none';
        }
    }

    // ============================================================
    // Open main form
    // ============================================================

    function openForm(
        assignments,
        sourceAssignment,
        infoMessage,
        selectedUnits,
        selectedOffset,
        courseId,
        courseData,
        sourceIsNewQuiz,
        selectedReleaseAmount,
        selectedReleaseUnits,
        selectedCopyAvailableDates
    ) {
        const dialog =
            createDialog();

        let options = '';

        for (
            const assignment
            of assignments
        ) {
            if (
                String(assignment.id) ===
                String(sourceAssignment.id)
            ) {
                continue;
            }

            options += `
                <option value="${escapeHtml(
                    assignment.id
                )}">
                    ${escapeHtml(
                        assignment.name
                    )}
                </option>
            `;
        }

        const messageHtml =
            infoMessage
                ? `
                    <p style="color:#222222;">
                        ${infoMessage}
                    </p>
                `
                : '';

        // --------------------------------------------------------
        // Available From / Until checkbox.
        //
        // Checked by default to preserve the existing behavior.
        // --------------------------------------------------------

        const dateOptionsHtml = `
            <hr
                style="margin-top:20px;"
            >

            <label
                style="
                    display:flex;
                    align-items:flex-start;
                    gap:8px;
                    margin-top:14px;
                    cursor:pointer;
                "
            >
                <input
                    id="caod_copy_available_dates"
                    type="checkbox"
                    ${selectedCopyAvailableDates
                        !== false
                        ? 'checked'
                        : ''}
                    style="margin-top:3px;"
                >

                <span>
                    <strong>
                        Copy and offset Available From / Until dates
                    </strong>

                    <br>

                    <span
                        style="
                            font-size:13px;
                            color:#555;
                        "
                    >
                        When unchecked, the destination's existing
                        Available From/Until dates are left unchanged.
                    </span>
                </span>
            </label>
        `;

        // --------------------------------------------------------
        // New Quiz result controls.
        //
        // These are hidden until the selected DESTINATION is
        // identified as a New Quiz.
        // --------------------------------------------------------

        const quizSettingsHtml = `
            <div
                id="caod_quiz_settings"
                style="display:none;"
            >
                <hr
                    style="margin-top:20px;"
                >

                <label
                    style="
                        display:flex;
                        align-items:flex-start;
                        gap:8px;
                        margin-top:14px;
                        cursor:pointer;
                    "
                >
                    <input
                        id="caod_schedule_results"
                        type="checkbox"
                        checked
                        style="margin-top:3px;"
                    >

                    <span>
                        <strong>
                            Schedule destination quiz results
                        </strong>

                        <br>

                        <span
                            style="
                                font-size:13px;
                                color:#555;
                            "
                        >
                            Canvas will automatically release
                            responses and correctness after the
                            selected delay.
                        </span>
                    </span>
                </label>

                <div
                    id="caod_release_options"
                    style="
                        margin-top:12px;
                        margin-left:24px;
                    "
                >
                    <label>
                        <strong>
                            Release after latest due date:
                        </strong>
                    </label>

                    <div
                        style="
                            display:flex;
                            gap:8px;
                            align-items:center;
                            margin-top:6px;
                        "
                    >
                        <input
                            id="caod_release_amount"
                            type="number"
                            min="0"
                            step="1"
                            value="${escapeHtml(
                                selectedReleaseAmount ??
                                7
                            )}"
                            style="
                                width:80px;
                                box-sizing:border-box;
                                padding:8px;
                            "
                        >

                        <select
                            id="caod_release_units"
                            style="
                                padding:8px;
                                min-width:100px;
                            "
                        >
                            <option
                                value="hours"
                                ${selectedReleaseUnits ===
                                'hours'
                                    ? 'selected'
                                    : ''}
                            >
                                hours
                            </option>

                            <option
                                value="days"
                                ${selectedReleaseUnits !==
                                'hours'
                                    ? 'selected'
                                    : ''}
                            >
                                days
                            </option>
                        </select>
                    </div>
                </div>
            </div>
        `;

        dialog.innerHTML = `
            <h2 style="margin-top:0;">
                Copy &amp; Offset Dates
            </h2>

            <p>
                Copy all
                <strong>Assign to</strong>
                options and dates from the current
                assignment to another assignment.
            </p>

            <p>
                <strong>
                    This will overwrite ALL existing
                    Assign to options and dates on the
                    destination.
                </strong>
            </p>

            <hr>

            <p>
                <strong>Copy from:</strong><br>
                ${escapeHtml(
                    sourceAssignment.name
                )}
            </p>

            <label
                style="
                    display:block;
                    margin-top:12px;
                "
            >
                <strong>
                    Copy to
                </strong>
            </label>

            <select
                id="caod_destination"
                style="
                    width:100%;
                    padding:8px;
                    margin-top:5px;
                "
            >
                <option value="none_chosen">
                    -- Choose an assignment --
                </option>

                ${options}
            </select>

            <div
                id="caod_destination_status"
                style="
                    margin-top:8px;
                    font-size:13px;
                    color:#666;
                    min-height:18px;
                "
            ></div>

            <label
                style="
                    display:block;
                    margin-top:14px;
                "
            >
                <strong>
                    Offset type
                </strong>
            </label>

            <select
                id="caod_units"
                style="
                    width:100%;
                    padding:8px;
                    margin-top:5px;
                "
            >
                <option
                    value="weeks"
                    ${selectedUnits ===
                    'weeks'
                        ? 'selected'
                        : ''}
                >
                    weeks
                </option>

                <option
                    value="days"
                    ${selectedUnits ===
                    'days'
                        ? 'selected'
                        : ''}
                >
                    days
                </option>
            </select>

            <label
                style="
                    display:block;
                    margin-top:14px;
                "
            >
                <strong>
                    Offset amount
                </strong>
            </label>

            <input
                id="caod_offset"
                type="number"
                step="1"
                value="${escapeHtml(
                    selectedOffset ?? 0
                )}"
                style="
                    width:100%;
                    box-sizing:border-box;
                    padding:8px;
                    margin-top:5px;
                "
            >

            ${dateOptionsHtml}

            ${quizSettingsHtml}

            ${messageHtml}

            <div
                style="
                    display:flex;
                    gap:10px;
                    justify-content:flex-end;
                    margin-top:20px;
                "
            >
                <button
                    type="button"
                    id="caod_cancel"
                    style="
                        padding:8px 14px;
                        border:1px solid #888;
                        border-radius:4px;
                        background:#eee;
                        cursor:pointer;
                    "
                >
                    Cancel
                </button>

                <button
                    type="button"
                    id="caod_submit"
                    style="
                        padding:8px 14px;
                        border:1px solid #2d5f8b;
                        border-radius:4px;
                        background:#2d5f8b;
                        color:white;
                        cursor:pointer;
                    "
                >
                    Copy Dates
                </button>
            </div>
        `;

        dialog.style.display =
            'block';

        // --------------------------------------------------------
        // Destination New Quiz detection.
        // --------------------------------------------------------

        const destinationSelect =
            document.getElementById(
                'caod_destination'
            );

        const destinationStatus =
            document.getElementById(
                'caod_destination_status'
            );

        const quizSettings =
            document.getElementById(
                'caod_quiz_settings'
            );

        let destinationIsNewQuiz =
            false;

        let destinationCheckNumber =
            0;

        async function checkDestination() {

            const destination =
                destinationSelect.value;

            destinationIsNewQuiz =
                false;

            quizSettings.style.display =
                'none';

            destinationStatus.textContent =
                '';

            if (
                destination ===
                'none_chosen'
            ) {
                return;
            }

            const checkNumber =
                ++destinationCheckNumber;

            destinationStatus.textContent =
                'Checking destination...';

            const isQuiz =
                await isDestinationNewQuiz(
                    courseId,
                    destination
                );

            if (
                checkNumber !==
                destinationCheckNumber
            ) {
                return;
            }

            destinationIsNewQuiz =
                isQuiz;

            if (isQuiz) {
                destinationStatus.textContent =
                    'New Quiz detected.';

                quizSettings.style.display =
                    'block';

            } else {
                destinationStatus.textContent =
                    'Regular assignment.';

                quizSettings.style.display =
                    'none';
            }
        }

        destinationSelect.addEventListener(
            'change',
            checkDestination
        );

        // --------------------------------------------------------
        // Result checkbox interaction.
        // --------------------------------------------------------

        const scheduleCheckbox =
            document.getElementById(
                'caod_schedule_results'
            );

        const releaseOptions =
            document.getElementById(
                'caod_release_options'
            );

        if (
            scheduleCheckbox &&
            releaseOptions
        ) {
            scheduleCheckbox.addEventListener(
                'change',
                function () {
                    releaseOptions.style.display =
                        scheduleCheckbox.checked
                            ? 'block'
                            : 'none';
                }
            );
        }

        // --------------------------------------------------------
        // Cancel.
        // --------------------------------------------------------

        document
            .getElementById(
                'caod_cancel'
            )
            .addEventListener(
                'click',
                closeDialog
            );

        // --------------------------------------------------------
        // Submit.
        // --------------------------------------------------------

        document
            .getElementById(
                'caod_submit'
            )
            .addEventListener(
                'click',
                async function () {

                    const destination =
                        destinationSelect.value;

                    const units =
                        document.getElementById(
                            'caod_units'
                        ).value;

                    const offsetString =
                        document.getElementById(
                            'caod_offset'
                        ).value;

                    const copyAvailableDates =
                        Boolean(
                            document.getElementById(
                                'caod_copy_available_dates'
                            )?.checked
                        );

                    const scheduleResults =
                        destinationIsNewQuiz &&
                        Boolean(
                            document.getElementById(
                                'caod_schedule_results'
                            )?.checked
                        );

                    const releaseAmount =
                        destinationIsNewQuiz
                            ? Number(
                                document.getElementById(
                                    'caod_release_amount'
                                )?.value ?? 7
                            )
                            : 7;

                    const releaseUnits =
                        destinationIsNewQuiz
                            ? (
                                document.getElementById(
                                    'caod_release_units'
                                )?.value ||
                                'days'
                            )
                            : 'days';

                    // ------------------------------------------------
                    // Validate destination.
                    // ------------------------------------------------

                    if (
                        destination ===
                        'none_chosen'
                    ) {
                        openForm(
                            assignments,
                            sourceAssignment,
                            '<strong>Please choose a destination assignment.</strong>',
                            units,
                            offsetString,
                            courseId,
                            courseData,
                            sourceIsNewQuiz,
                            releaseAmount,
                            releaseUnits,
                            copyAvailableDates
                        );

                        return;
                    }

                    // ------------------------------------------------
                    // Validate date offset.
                    // ------------------------------------------------

                    const offset =
                        Number(
                            offsetString || 0
                        );

                    if (
                        !Number.isFinite(
                            offset
                        )
                    ) {
                        openForm(
                            assignments,
                            sourceAssignment,
                            '<strong>Offset amount must be a valid number.</strong>',
                            units,
                            offsetString,
                            courseId,
                            courseData,
                            sourceIsNewQuiz,
                            releaseAmount,
                            releaseUnits,
                            copyAvailableDates
                        );

                        return;
                    }

                    // ------------------------------------------------
                    // Validate result-release delay.
                    // ------------------------------------------------

                    if (
                        scheduleResults &&
                        (
                            !Number.isFinite(
                                releaseAmount
                            ) ||
                            releaseAmount < 0
                        )
                    ) {
                        openForm(
                            assignments,
                            sourceAssignment,
                            '<strong>Result release delay must be zero or greater.</strong>',
                            units,
                            offsetString,
                            courseId,
                            courseData,
                            sourceIsNewQuiz,
                            releaseAmount,
                            releaseUnits,
                            copyAvailableDates
                        );

                        return;
                    }

                    try {
                        closeDialog();

                        showMessage(
                            '<strong>Copying dates...</strong><br>' +
                            'Please do not navigate away from this page.'
                        );

                        // --------------------------------------------
                        // Copy assignment dates and overrides.
                        // --------------------------------------------

                        await updateAssignment(
                            courseId,
                            destination,
                            sourceAssignment,
                            offset,
                            units,
                            courseData,
                            copyAvailableDates
                        );

                        // --------------------------------------------
                        // Schedule result release on destination
                        // New Quiz, using its newly copied dates.
                        // --------------------------------------------

                        let successMessage =
                            '<strong>Success! Dates copied.</strong>';

                        if (
                            destinationIsNewQuiz &&
                            scheduleResults
                        ) {
                            const destinationDates =
                                await loadAssignmentDateDetails(
                                    courseId,
                                    destination
                                );

                            const revealAt =
                                await scheduleQuizResultRelease(
                                    courseId,
                                    destination,
                                    destinationDates,
                                    courseData,
                                    releaseAmount,
                                    releaseUnits
                                );

                            successMessage +=
                                '<br><br>' +
                                '<strong>' +
                                'Destination quiz result release scheduled:' +
                                '</strong><br>' +
                                escapeHtml(
                                    revealAt.format(
                                        'dddd, MMMM D, YYYY [at] h:mm A z'
                                    )
                                );
                        }

                        hideMessage();

                        openForm(
                            assignments,
                            sourceAssignment,
                            successMessage,
                            units,
                            offset,
                            courseId,
                            courseData,
                            sourceIsNewQuiz,
                            releaseAmount,
                            releaseUnits,
                            copyAvailableDates
                        );

                    } catch (error) {

                        console.error(
                            'Copy & Offset Assignment Dates:',
                            error
                        );

                        hideMessage();

                        openForm(
                            assignments,
                            sourceAssignment,
                            '<strong>' +
                            escapeHtml(
                                error.message ||
                                'Unknown Canvas error.'
                            ) +
                            '</strong>',
                            units,
                            offset,
                            courseId,
                            courseData,
                            sourceIsNewQuiz,
                            releaseAmount,
                            releaseUnits,
                            copyAvailableDates
                        );
                    }
                }
            );
    }

    // ============================================================
    // Load everything needed for the form
    // ============================================================

    async function openCopyDates() {
        const pageInfo =
            getPageInfo();

        if (!pageInfo) {
            alert(
                'This does not appear to be a Canvas assignment or quiz page.'
            );

            return;
        }

        try {
            showMessage(
                '<strong>Loading assignments...</strong><br>' +
                'Please wait.'
            );

            const [
                assignments,
                courseData,
                sourceAssignment
            ] = await Promise.all([
                loadAllAssignments(
                    pageInfo.courseId
                ),

                loadCourse(
                    pageInfo.courseId
                ),

                getCurrentAssignment(
                    pageInfo
                )
            ]);

            const sourceIsNewQuiz =
                isCurrentPageNewQuiz();

            hideMessage();

            openForm(
                assignments,
                sourceAssignment,
                null,
                'weeks',
                0,
                courseData.id,
                courseData,
                sourceIsNewQuiz,
                7,
                'days',
                true
            );

        } catch (error) {

            console.error(
                'Copy & Offset Assignment Dates:',
                error
            );

            hideMessage();

            showMessage(
                '<strong>Error loading assignment data.</strong><br>' +
                escapeHtml(
                    error.message
                )
            );
        }
    }

    // ============================================================
    // Add button
    // ============================================================

    function addButton() {

        if (
            document.getElementById(
                'caod_button'
            )
        ) {
            return;
        }

        const pageInfo =
            getPageInfo();

        if (!pageInfo) {
            return;
        }

        const button =
            document.createElement(
                'button'
            );

        button.id =
            'caod_button';

        button.type =
            'button';

        button.textContent =
            'Copy & Offset Dates';

        Object.assign(button.style, {
            position: 'fixed',
            bottom: '25px',
            right: '25px',
            zIndex: '999998',
            padding: '11px 16px',
            border: '1px solid #234f7d',
            borderRadius: '6px',
            background: '#2d5f8b',
            color: '#ffffff',
            fontSize: '14px',
            fontWeight: '600',
            cursor: 'pointer',
            boxShadow:
                '0 3px 10px rgba(0,0,0,0.25)'
        });

        button.addEventListener(
            'mouseenter',
            function () {
                button.style.filter =
                    'brightness(0.9)';
            }
        );

        button.addEventListener(
            'mouseleave',
            function () {
                button.style.filter =
                    '';
            }
        );

        button.addEventListener(
            'click',
            openCopyDates
        );

        document.body.appendChild(
            button
        );
    }

    // ============================================================
    // Initialize
    // ============================================================

    function initialize() {

        addButton();

        const observer =
            new MutationObserver(
                function () {

                    if (
                        !document.getElementById(
                            'caod_button'
                        )
                    ) {
                        addButton();
                    }
                }
            );

        observer.observe(
            document.body,
            {
                childList: true,
                subtree: true
            }
        );
    }

    setTimeout(
        initialize,
        1000
    );

})();
