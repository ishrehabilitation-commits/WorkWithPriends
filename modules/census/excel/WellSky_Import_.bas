Attribute VB_Name = "WellSky_Import_"
Option Explicit
'**************************************************************************
' WellSky -> Therapy Schedule
' Fills the 1st Med, 2nd Med and AMU-Psych tgt from the WellSky Rehab
' Census tab in WorkWithPriends ("Copy for Schedule" button, or the file).
'
' Only these columns are written:  A  C  F  G  H  I  J  K  M  N  P
' Cell formatting is never changed. Rooms are matched on column B.
' At the end, rows whose room has nobody on the WellSky census (discharged,
' or added by mistake) are cleared in A and C:P. Column B and formulas stay.
' Rows whose column D says DIALYSIS ROOM are never touched.
' A patient who changed rooms takes their row with them: before anything is cleared,
' each outgoing patient is matched to the census on name + admit date (column N's
' first line), or name + age when there's no admit date, and the old row's typed-in
' cells (D, E, L, M, O, N's later lines, anything WellSky leaves blank) go to the
' new row. Rows it can't be sure about are listed under "Check these" and nothing is
' moved; a row is cleared only when its patient is nowhere on the census.
' With "Same patient in room: only fill blanks" ticked in the Census tab, a row
' that already has the same patient only gets its empty cells filled.
'
' After a clean update it undoes last run's Team sheet layout, runs
' Run_All_Macros (which clears and refills Team 1-3 in place), then lays out the Team 1-3
' sheets: each patient on two half-height rows, and on the second row, in D, a bold
' flags line (abnormal vitals in the last 24 h, critical labs, X-ray/ABG orders).
'**************************************************************************

Private Const TAG As String = "#WELLSKY-SCHEDULE"
Private Const MAX_ROW As Long = 200
Private Const TEAM_SHEETS As String = "Team 1,Team 2,Team 3"
Private Const LAST_TEAM_COL As Long = 16          ' P
Private Const LAST_SCHED_COL As Long = 16         ' P, last patient column on the schedule sheets
Private Const FLAGS_FONT_SIZE As Long = 9
Private Const FLAGS_COLOR As Long = &H1C1CA0      ' dark red (BGR); 0 for black
Private layoutError As String

Public Sub UpdateFromWellSky()
    Dim txt As String, lines() As String, hdr() As String, f() As String
    Dim data As Object, rec As Object, seen As Object
    Dim i As Long, j As Long, r As Long, s As Long
    Dim tgt As Variant, ws As Worksheet
    Dim fn As Variant, msg As String, errMsg As String
    Dim wasProtected(0 To 2) As Boolean
    Dim key As String, curName As String, rk As String
    Dim noRoom As String, notOnSheet As String, changedList As String, vacatedList As String
    Dim movedList As String, checkList As String, clearedList As String
    Dim toReplace As Collection, toVacate As Collection, item As Variant
    Dim updated As Long, cleared As Long, filled As Long, moved As Long, checks As Long
    Dim fillBlanks As Boolean, blankOnly As Boolean, finishMsg As String
    Dim rowOf As Object, pats As Collection, replaceSet As Object, outcome As Object
    Dim moveIn As Object, snaps As Object, res As Variant, toPos As Variant, fromPos As Variant

    '--- 1. Get the export (clipboard first, then ask for the file) ---
    txt = ClipboardText()
    If Left$(txt, Len(TAG)) <> TAG Then
        fn = Application.GetOpenFilename("WellSky schedule export (*.txt;*.tsv),*.txt;*.tsv", , _
             "Pick the schedule file from the WorkWithPriends Census tab")
        If VarType(fn) = vbBoolean Then Exit Sub
        txt = ReadUtf8(CStr(fn))
        If Left$(txt, Len(TAG)) <> TAG Then
            MsgBox "That doesn't look like a WellSky schedule export." & vbLf & _
                   "In the WorkWithPriends Census tab click 'Copy for Schedule' and run this again.", vbExclamation
            Exit Sub
        End If
    End If

    '--- 2. Parse it: one record per room ---
    txt = Replace(txt, vbCrLf, vbLf)
    lines = Split(txt, vbLf)
    If UBound(lines) < 1 Then Exit Sub
    fillBlanks = InStr(lines(0), vbTab & "fillBlanks=1") > 0
    hdr = Split(lines(1), vbTab)
    Set data = CreateObject("Scripting.Dictionary")
    Set seen = CreateObject("Scripting.Dictionary")
    For i = 2 To UBound(lines)
        If Len(Trim$(lines(i))) > 0 Then
            f = Split(lines(i), vbTab)
            Set rec = CreateObject("Scripting.Dictionary")
            For j = 0 To UBound(hdr)
                If j <= UBound(f) Then rec(hdr(j)) = Unescape(f(j)) Else rec(hdr(j)) = ""
            Next j
            If rec("room") = "" Then
                noRoom = noRoom & vbLf & "   " & rec("A")
            Else
                ' Who this is, for following a patient who changed rooms: age from "(64M)",
                ' admit date from the {LINE1} value of column N.
                rec("_age") = AgeOf(rec("A"))
                If Left$(rec("N"), 7) = "{LINE1}" Then rec("_admit") = AdmitKey(Mid$(rec("N"), 8)) Else rec("_admit") = ""
                Set data(UCase$(rec("room"))) = rec
            End If
        End If
    Next i

    tgt = Array(shPatientRooms, sh2ndMed, shAMUPsych)

    '--- 3. First pass: rooms with a different patient now, and rooms nobody is in any more ---
    Set toReplace = New Collection
    Set toVacate = New Collection
    Set rowOf = CreateObject("Scripting.Dictionary")        ' room -> Array(sheet, row)
    Set replaceSet = CreateObject("Scripting.Dictionary")   ' "sheet|row" of rows getting a new patient
    Set pats = New Collection                               ' every named row: Array(sheet, row, name, age, admit)
    For s = 0 To UBound(tgt)
        Set ws = tgt(s)
        For r = 3 To MAX_ROW
            If UCase$(Trim$(ws.Cells(r, "B").Value & "")) = "RM#" Then Exit For
            key = RoomKey(ws.Cells(r, "B").Value & "")
            curName = Trim$(ws.Cells(r, "A").Value & "")
            If key <> "" And Not IsDialysisRow(ws, r) Then
                If Not rowOf.Exists(key) Then rowOf(key) = Array(s, r)
                If curName <> "" Then
                    filled = filled + 1
                    pats.Add Array(s, r, curName, AgeOf(curName), SheetAdmit(ws, r))
                End If
                If data.Exists(key) Then
                    seen(key) = True
                    If curName <> "" And NameKey(curName) <> NameKey(data(key)("A")) Then
                        toReplace.Add Array(s, r, key, curName)
                        replaceSet(s & "|" & r) = True
                    End If
                ElseIf RowHasText(ws, r) Then
                    vacatedList = vacatedList & vbLf & "   " & key & ":  " & IIf(curName = "", "(no name)", OneLine(curName))
                    toVacate.Add Array(s, r, key, curName)
                End If
            End If
        Next r
    Next s

    ' Guard against the wrong facility's export wiping the sheets.
    If data.Count > 0 And seen.Count = 0 Then
        MsgBox "None of the rooms in this WellSky export are on the schedule sheets, so nothing was changed." & vbLf & _
               "Check the facility picked in the WorkWithPriends header and copy again.", vbExclamation, "WellSky update"
        Exit Sub
    End If
    If toVacate.Count > 5 And toVacate.Count * 2 > filled Then
        If MsgBox("WellSky has nobody in " & toVacate.Count & " of the " & filled & " filled rooms:" & vacatedList & vbLf & vbLf & _
                  "Clear them all?  (No = update everything else and leave these rows.)", _
                  vbYesNo + vbExclamation, "WellSky update") = vbNo Then
            Set toVacate = New Collection
        End If
    End If

    '--- 3b. Follow patients who changed rooms ---
    ' Every row about to be cleared (new patient in the room, or nobody there now) is matched
    ' to the WellSky census on name + admit date (or name + age when either side has no admit
    ' date). A patient found in another room takes the row's typed-in cells along. Ambiguous
    ' matches move nothing and are listed for a person to check.
    Set outcome = CreateObject("Scripting.Dictionary")      ' "sheet|row" -> Array(kind, text, sheet, row)
    Set moveIn = CreateObject("Scripting.Dictionary")       ' "sheet|row" of rows a patient moves into
    For Each item In toReplace
        outcome(item(0) & "|" & item(1)) = FollowPatient(item, data, pats, rowOf, replaceSet, tgt)
    Next item
    For Each item In toVacate
        outcome(item(0) & "|" & item(1)) = FollowPatient(item, data, pats, rowOf, replaceSet, tgt)
    Next item
    For Each item In outcome.Keys
        res = outcome(item)
        If res(0) = "move" Then moveIn(res(2) & "|" & res(3)) = item
    Next item

    ' Snapshot every moving row before anything is cleared, so swaps don't overwrite each other.
    Set snaps = CreateObject("Scripting.Dictionary")
    For Each item In moveIn.Keys
        fromPos = Split(moveIn(item), "|")
        snaps.Add moveIn(item), SnapRow(tgt(CLng(fromPos(0))), CLng(fromPos(1)))
    Next item

    '--- 4. Write ---
    Application.ScreenUpdating = False
    Application.EnableEvents = False
    On Error GoTo CleanUp

    For s = 0 To UBound(tgt)
        Set ws = tgt(s)
        wasProtected(s) = ws.ProtectContents
        If wasProtected(s) Then ws.Unprotect
    Next s

    ' New patient in the room: clear the old one first so nothing carries over.
    For Each item In toReplace
        Set ws = tgt(item(0))
        ClearPatientRow ws, CLng(item(1))
        rk = item(0) & "|" & item(1)
        res = outcome(rk)
        If moveIn.Exists(rk) Then
            ' The new patient came from another room (listed under Moved).
            If res(0) = "gone" Then clearedList = clearedList & vbLf & "   " & item(2) & ":  " & OneLine(item(3))
        Else
            changedList = changedList & vbLf & "   " & item(2) & ":  " & OneLine(item(3)) & "  ->  " & data(item(2))("A")
        End If
        If res(0) = "check" Then
            checkList = checkList & vbLf & "   " & item(2) & ":  " & OneLine(item(3)) & " - " & res(1) & _
                        ". Row cleared for the new patient; typed-in cells not moved."
            checks = checks + 1
        End If
    Next item

    ' A patient who changed rooms: their old row's cells go into the new row. The update
    ' below then sees the same patient in the room and treats the row like any other.
    For Each item In moveIn.Keys
        toPos = Split(item, "|")
        fromPos = Split(moveIn(item), "|")
        Set ws = tgt(CLng(toPos(0)))
        WriteSnap ws, CLng(toPos(1)), snaps(moveIn(item))
        movedList = movedList & vbLf & "   " & OneLine(ws.Cells(CLng(toPos(1)), "A").Value & "") & ":  " & _
                    RoomKey(tgt(CLng(fromPos(0))).Cells(CLng(fromPos(1)), "B").Value & "") & "  ->  " & _
                    RoomKey(ws.Cells(CLng(toPos(1)), "B").Value & "")
        moved = moved + 1
    Next item

    For s = 0 To UBound(tgt)
        Set ws = tgt(s)
        For r = 3 To MAX_ROW
            If UCase$(Trim$(ws.Cells(r, "B").Value & "")) = "RM#" Then Exit For
            key = RoomKey(ws.Cells(r, "B").Value & "")
            If key <> "" And data.Exists(key) And Not IsDialysisRow(ws, r) Then
                Set rec = data(key)
                ' Same patient already in the room: only fill what's empty.
                curName = Trim$(ws.Cells(r, "A").Value & "")
                blankOnly = fillBlanks And curName <> "" And NameKey(curName) = NameKey(rec("A"))
                ApplyValue ws.Cells(r, "A"), rec("A"), blankOnly
                ApplyValue ws.Cells(r, "C"), rec("C"), blankOnly
                ApplyValue ws.Cells(r, "F"), rec("F"), blankOnly
                ApplyValue ws.Cells(r, "G"), rec("G"), blankOnly
                ApplyValue ws.Cells(r, "H"), rec("H"), blankOnly
                ApplyValue ws.Cells(r, "I"), rec("I"), blankOnly
                ApplyValue ws.Cells(r, "J"), rec("J"), blankOnly
                ApplyValue ws.Cells(r, "K"), rec("K"), blankOnly
                ApplyValue ws.Cells(r, "M"), rec("M"), blankOnly
                ApplyValue ws.Cells(r, "N"), rec("N"), blankOnly
                ApplyValue ws.Cells(r, "P"), rec("P"), blankOnly
                updated = updated + 1
            End If
        Next r
    Next s

    '--- 5. Cleanup: discharged (or wrongly added) patients ---
    ' Cleared only when the patient is gone from the census or moved to another row; a
    ' row we can't be sure about is left as it is.
    For Each item In toVacate
        Set ws = tgt(item(0))
        res = outcome(item(0) & "|" & item(1))
        If res(0) = "check" Then
            checkList = checkList & vbLf & "   " & item(2) & ":  " & IIf(item(3) = "", "(no name)", OneLine(item(3))) & _
                        " - " & res(1) & ". Row left as it is."
            checks = checks + 1
        Else
            ClearPatientRow ws, CLng(item(1))
            cleared = cleared + 1
            If res(0) = "gone" Then clearedList = clearedList & vbLf & "   " & item(2) & ":  " & IIf(item(3) = "", "(no name)", OneLine(item(3)))
        End If
    Next item

    For Each item In data.Keys
        If Not seen.Exists(item) Then notOnSheet = notOnSheet & vbLf & "   " & item & ":  " & data(item)("A")
    Next item

CleanUp:
    If Err.Number <> 0 Then errMsg = "Stopped on an error: " & Err.Description & vbLf & vbLf
    On Error Resume Next
    For s = 0 To UBound(tgt)
        If wasProtected(s) Then tgt(s).Protect
    Next s
    Application.EnableEvents = True
    Application.ScreenUpdating = True
    On Error GoTo 0

    If errMsg = "" Then finishMsg = FinishSchedule(data)

    msg = errMsg & "Updated " & updated & " patient row(s)."
    If moved > 0 Then msg = msg & vbLf & moved & " patient(s) changed rooms; their typed-in cells moved with them."
    If checks > 0 Then msg = msg & vbLf & checks & " row(s) to check (see below)."
    msg = msg & finishMsg
    If movedList <> "" Then msg = msg & vbLf & vbLf & "Moved rooms (row cells came along):" & movedList
    If changedList <> "" Then msg = msg & vbLf & vbLf & "New patient in these rooms:" & changedList
    If clearedList <> "" Then msg = msg & vbLf & vbLf & "Cleared (not on the WellSky census):" & clearedList
    If checkList <> "" Then msg = msg & vbLf & vbLf & "Check these (couldn't tell for sure who moved where):" & checkList
    If notOnSheet <> "" Then msg = msg & vbLf & vbLf & "Room not found on the schedule:" & notOnSheet
    If noRoom <> "" Then msg = msg & vbLf & vbLf & "No room assigned in WellSky:" & noRoom
    MsgBox msg, IIf(errMsg = "", vbInformation, vbExclamation), "WellSky update"
End Sub

'--- following a patient who changed rooms ---

' What happens to a row that's about to be cleared. item = Array(sheet, row, room, name).
' Returns Array(kind, text, toSheet, toRow):
'   "move"   the patient is in WellSky room `text`, which is row toRow on sheet toSheet
'   "gone"   nobody on the census matches: really discharged
'   "check"  can't be sure (text says why); nothing is moved
Private Function FollowPatient(item As Variant, data As Object, pats As Collection, rowOf As Object, _
                               replaceSet As Object, tgt As Variant) As Variant
    Dim nm As String, age As Long, adm As String, k As Variant, sc As Long
    Dim best As Long, n As Long, found As String, p As Variant, mine As Long
    Dim dst As Variant, dws As Worksheet

    FollowPatient = Array("gone", "", -1, -1)
    nm = item(3)
    If nm = "" Then Exit Function
    age = AgeOf(nm)
    adm = SheetAdmit(tgt(item(0)), CLng(item(1)))

    For Each k In data.Keys
        sc = MatchScore(nm, age, adm, data(k)("A"), data(k)("_age"), data(k)("_admit"))
        If sc > best Then
            best = sc: n = 1: found = k
        ElseIf sc = best And sc > 0 Then
            n = n + 1
        End If
    Next k
    If best = 0 Then Exit Function
    If n > 1 Then FollowPatient = Array("check", n & " patients on the census match", -1, -1): Exit Function
    If best = 1 Then FollowPatient = Array("check", "maybe " & found & " (name matches, no age or admit date to confirm)", -1, -1): Exit Function

    ' The other way round: that census patient must match this row and no other row.
    best = 0: n = 0
    For Each p In pats
        sc = MatchScore(p(2), p(3), p(4), data(found)("A"), data(found)("_age"), data(found)("_admit"))
        If p(0) = item(0) And p(1) = item(1) Then mine = sc
        If sc > best Then
            best = sc: n = 1
        ElseIf sc = best And sc > 0 Then
            n = n + 1
        End If
    Next p
    If n > 1 Or mine < best Then
        FollowPatient = Array("check", "more than one row could be the patient now in " & found, -1, -1)
        Exit Function
    End If

    If Not rowOf.Exists(found) Then
        FollowPatient = Array("check", "now in " & found & ", which isn't on the schedule", -1, -1)
        Exit Function
    End If
    dst = rowOf(found)
    If dst(0) = item(0) And dst(1) = item(1) Then Exit Function
    Set dws = tgt(dst(0))
    ' The new row must be one that's being emptied for them (or already empty).
    If Not replaceSet.Exists(dst(0) & "|" & dst(1)) And Trim$(dws.Cells(dst(1), "A").Value & "") <> "" Then
        FollowPatient = Array("check", "also on the schedule in " & found, -1, -1)
        Exit Function
    End If
    FollowPatient = Array("move", found, dst(0), dst(1))
End Function

' How sure we are that two entries are the same patient:
'   3 same name and admit date (ages may differ by a birthday)
'   2 same name and age, no admit date on one side
'   1 same name, nothing else to compare
'   0 not the same patient
Private Function MatchScore(ByVal nmA As String, ByVal ageA As Long, ByVal admA As String, _
                            ByVal nmB As String, ByVal ageB As Long, ByVal admB As String) As Long
    If NameKey(nmA) <> NameKey(nmB) Then Exit Function
    If ageA >= 0 And ageB >= 0 Then
        If Abs(ageA - ageB) > 1 Then Exit Function
    End If
    If admA <> "" And admB <> "" Then
        If admA = admB Then MatchScore = 3
        Exit Function
    End If
    If ageA >= 0 And ageB >= 0 Then
        If ageA = ageB Then MatchScore = 2
        Exit Function
    End If
    MatchScore = 1
End Function

' "Smith, John (64M)" -> 64; -1 when there's no age.
Private Function AgeOf(ByVal nm As String) As Long
    Dim p As Long, q As Long
    AgeOf = -1
    p = InStr(nm, "(")
    If p = 0 Then Exit Function
    q = p + 1
    Do While q <= Len(nm) And Mid$(nm, q, 1) Like "#"
        q = q + 1
    Loop
    If q > p + 1 Then AgeOf = CLng(Mid$(nm, p + 1, q - p - 1))
End Function

' The admit date on the schedule: first line of column N.
Private Function SheetAdmit(ByVal ws As Worksheet, ByVal r As Long) As String
    SheetAdmit = AdmitKey(ws.Cells(r, "N").Value)
End Function

' "10/20/26", "10-20", "Admit 10/20/2026" or a real date -> "10/20"; "" if there's none.
' Month and day only, so a date typed without the year still matches.
Private Function AdmitKey(ByVal v As Variant) As String
    Dim s As String, p As Long, parts() As String, m As Long, d As Long
    If VarType(v) = vbDate Then AdmitKey = Format$(v, "mm/dd"): Exit Function
    s = Replace(CStr(v & ""), vbCr, "")
    p = InStr(s, vbLf)
    If p > 0 Then s = Left$(s, p - 1)
    For p = 1 To Len(s)
        If Mid$(s, p, 1) Like "#" Then Exit For
    Next p
    If p > Len(s) Then Exit Function
    parts = Split(Replace(Trim$(Mid$(s, p)), "-", "/"), "/")
    If UBound(parts) < 1 Then Exit Function
    If Not IsNumeric(parts(0)) Then Exit Function
    If Not IsNumeric(Left$(parts(1), 2)) Then Exit Function
    m = CLng(parts(0)): d = CLng(Val(Left$(parts(1), 2)))
    If m < 1 Or m > 12 Or d < 1 Or d > 31 Then Exit Function
    AdmitKey = Format$(m, "00") & "/" & Format$(d, "00")
End Function

' The typed-in cells of a row (A and C:P; formulas and column B stay put), with any bold,
' italic, underline, strikethrough or font color, so "DNR" stays bold in its new row.
Private Function SnapRow(ByVal ws As Worksheet, ByVal r As Long) As Collection
    Dim c As Range, col As Long
    Set SnapRow = New Collection
    For col = 1 To LAST_SCHED_COL
        If col <> 2 Then
            Set c = ws.Cells(r, col)
            If Not c.HasFormula Then
                If Not c.MergeCells Or c.Address = c.MergeArea.Cells(1, 1).Address Then
                    If Len(Trim$(c.Value & "")) > 0 Then SnapRow.Add Array(col, c.Value, c.PrefixCharacter, FontRuns(c))
                End If
            End If
        End If
    Next col
End Function

Private Sub WriteSnap(ByVal ws As Worksheet, ByVal r As Long, ByVal snap As Collection)
    Dim item As Variant, c As Range, run As Variant
    For Each item In snap
        Set c = ws.Cells(r, item(0))
        If Not c.HasFormula And (Not c.MergeCells Or c.Address = c.MergeArea.Cells(1, 1).Address) Then
            If VarType(item(1)) = vbString And item(2) <> "" Then c.Value = item(2) & item(1) Else c.Value = item(1)
            If IsArray(item(3)) Then
                On Error Resume Next
                For Each run In item(3)
                    With c.Characters(run(0), run(1)).Font
                        .Bold = run(2): .Italic = run(3): .Underline = run(4)
                        .Strikethrough = run(5): .Color = run(6)
                    End With
                Next run
                On Error GoTo 0
            End If
        End If
    Next item
End Sub

' Font runs of a text cell: Array of Array(start, length, bold, italic, underline, strike, color).
' Empty for numbers and dates, or if Excel won't say.
Private Function FontRuns(ByVal c As Range) As Variant
    Dim n As Long, i As Long, k As String, last As String, out() As Variant, cnt As Long
    Dim b As Variant, it As Variant, u As Variant, st As Variant, co As Variant, start As Long
    If VarType(c.Value) <> vbString Then Exit Function
    n = Len(c.Value)
    On Error GoTo Done
    With c.Font
        If Not (IsNull(.Bold) Or IsNull(.Italic) Or IsNull(.Underline) Or IsNull(.Strikethrough) Or IsNull(.Color)) Then
            FontRuns = Array(Array(1, n, .Bold, .Italic, .Underline, .Strikethrough, .Color))
            Exit Function
        End If
    End With
    ' Mixed formatting: walk the characters and keep one entry per run of the same look.
    ReDim out(0 To n - 1)
    For i = 1 To n + 1
        If i <= n Then
            With c.Characters(i, 1).Font
                k = .Bold & "|" & .Italic & "|" & .Underline & "|" & .Strikethrough & "|" & .Color
            End With
        End If
        If i > 1 And (i > n Or k <> last) Then
            out(cnt) = Array(start, i - start, b, it, u, st, co)
            cnt = cnt + 1
        End If
        If i <= n And (i = 1 Or k <> last) Then
            start = i
            With c.Characters(i, 1).Font
                b = .Bold: it = .Italic: u = .Underline: st = .Strikethrough: co = .Color
            End With
            last = k
        End If
    Next i
    ReDim Preserve out(0 To cnt - 1)
    FontRuns = out
Done:
End Function

'--- after the update: the workbook's own macros, then the Team sheet layout ---
Private Function FinishSchedule(data As Object) As String
    Dim sheetList As Variant, i As Long, ws As Worksheet, out As String, n As Long

    ' Run_All_Macros clears and refills the Team sheets in place, so last run's extra
    ' column and rows have to go first or its rows would land one column off.
    sheetList = Split(TEAM_SHEETS, ",")
    For i = 0 To UBound(sheetList)
        Set ws = Nothing
        On Error Resume Next
        Set ws = ThisWorkbook.Worksheets(sheetList(i))
        On Error GoTo 0
        If Not ws Is Nothing Then
            If Not UndoTeamLayout(ws) Then
                FinishSchedule = vbLf & vbLf & "Couldn't undo the old layout on " & sheetList(i) & ": " & layoutError & _
                                 vbLf & "Run_All_Macros was not run."
                Exit Function
            End If
        End If
    Next i

    On Error Resume Next
    Application.Run "'" & ThisWorkbook.Name & "'!Run_All_Macros"
    If Err.Number <> 0 Then
        FinishSchedule = vbLf & vbLf & "Run_All_Macros stopped: " & Err.Description & vbLf & "Team sheets were not laid out."
        Err.Clear
        Exit Function
    End If
    On Error GoTo 0

    For i = 0 To UBound(sheetList)
        Set ws = Nothing
        On Error Resume Next
        Set ws = ThisWorkbook.Worksheets(sheetList(i))
        On Error GoTo 0
        If ws Is Nothing Then
            out = out & vbLf & "   " & sheetList(i) & ": sheet not found"
        Else
            n = LayoutTeamSheet(ws, data)
            If n = -1 Then
                out = out & vbLf & "   " & sheetList(i) & ": already laid out, left as is"
            ElseIf n = -2 Then
                out = out & vbLf & "   " & sheetList(i) & ": stopped on an error: " & layoutError
            Else
                out = out & vbLf & "   " & sheetList(i) & ": " & n & " patient(s)"
            End If
        End If
    Next i
    FinishSchedule = vbLf & vbLf & "Ran Run_All_Macros. Team sheets:" & out
End Function

' Lays out one Team sheet. Returns the number of patient rows, -1 if it was laid out
' already, or -2 on an error (see layoutError).
Private Function LayoutTeamSheet(ws As Worksheet, data As Object) As Long
    Dim hdr As Long, endRow As Long, r As Long, k As Long, h As Double
    Dim patRows As Collection, wasProtected As Boolean, rec As Object
    Dim alerts As Boolean

    hdr = FindPatientHeader(ws)
    If hdr = 0 Then Exit Function

    ' Patients end at the repeated "Patient" header; without one, at the first empty name.
    For r = hdr + 1 To MAX_ROW
        If IsPatientHeader(ws, r) Then endRow = r: Exit For
    Next r
    Set patRows = New Collection
    For r = hdr + 1 To IIf(endRow > 0, endRow - 1, MAX_ROW)
        If Len(Trim$(ws.Cells(r, "A").Value & "")) > 0 Then
            patRows.Add r
        ElseIf endRow = 0 And patRows.Count > 0 Then
            Exit For
        End If
    Next r
    If patRows.Count = 0 Then Exit Function
    If IsFlagsRow(ws, patRows(1) + 1) Then LayoutTeamSheet = -1: Exit Function

    alerts = Application.DisplayAlerts
    On Error GoTo Fail
    wasProtected = ws.ProtectContents
    If wasProtected Then ws.Unprotect
    Application.DisplayAlerts = False   ' merging asks before dropping empty cells

    ' Bottom-up so row numbers above stay put. Each patient gets a second, flags row:
    ' every column but D merges down, and D on the new row holds the flags.
    For k = patRows.Count To 1 Step -1
        r = patRows(k)
        Set rec = FindPatient(data, ws.Cells(r, "B").Value & "", ws.Cells(r, "A").Value & "")
        h = ws.Rows(r).RowHeight
        ws.Rows(r + 1).Insert Shift:=xlDown, CopyOrigin:=xlFormatFromLeftOrAbove
        ws.Rows(r).RowHeight = h / 2
        ws.Rows(r + 1).RowHeight = h / 2
        MergeDown ws, r
        ' No line between the diagnosis and its flags row: D reads as one box per patient.
        ws.Cells(r, "D").Borders(xlEdgeBottom).LineStyle = xlNone
        ws.Cells(r + 1, "D").Borders(xlEdgeTop).LineStyle = xlNone
        WriteFlags ws.Cells(r + 1, "D"), Field(rec, "flags")
    Next k

    Application.DisplayAlerts = alerts
    If wasProtected Then ws.Protect
    LayoutTeamSheet = patRows.Count
    Exit Function

Fail:
    layoutError = Err.Description
    Application.DisplayAlerts = alerts
    If wasProtected Then ws.Protect
    LayoutTeamSheet = -2
End Function

' Puts a Team sheet back the way Run_All_Macros expects it: removes each patient's
' flags row and restores the row height. Sheets laid out by the older version (column D
' split into D:E) also lose column E. Deleting whole rows and columns shrinks the merges
' with them. Does nothing if the sheet isn't laid out.
Private Function UndoTeamLayout(ws As Worksheet) As Boolean
    Dim hdr As Long, endRow As Long, r As Long, h As Double, w As Double
    Dim wasProtected As Boolean, alerts As Boolean, splitDE As Boolean

    UndoTeamLayout = True
    hdr = FindPatientHeader(ws)
    If hdr = 0 Then Exit Function
    splitDE = ws.Cells(hdr, "D").MergeArea.Columns.Count > 1

    ' Only the patient rows: up to the repeated "Patient" header, or the first empty name.
    For r = hdr + 1 To hdr + 2 * MAX_ROW
        If IsPatientHeader(ws, r) Then Exit For
        If Len(Trim$(ws.Cells(r, "A").Value & "")) = 0 And Not ws.Cells(r, "A").MergeCells Then Exit For
    Next r
    endRow = r

    alerts = Application.DisplayAlerts
    On Error GoTo Fail
    wasProtected = ws.ProtectContents
    If wasProtected Then ws.Unprotect
    Application.DisplayAlerts = False

    For r = endRow - 1 To hdr + 2 Step -1
        If IsFlagsRow(ws, r) Then
            h = ws.Rows(r - 1).RowHeight + ws.Rows(r).RowHeight
            ws.Rows(r).Delete
            ws.Rows(r - 1).RowHeight = h
        End If
    Next r

    If splitDE Then
        w = ws.Columns("D").ColumnWidth + ws.Columns("E").ColumnWidth
        ws.Columns("E").Delete
        ws.Columns("D").ColumnWidth = w
    End If

    Application.DisplayAlerts = alerts
    If wasProtected Then ws.Protect
    Exit Function

Fail:
    layoutError = Err.Description
    Application.DisplayAlerts = alerts
    If wasProtected Then ws.Protect
    UndoTeamLayout = False
End Function

Private Function FindPatientHeader(ws As Worksheet) As Long
    Dim r As Long
    For r = 1 To MAX_ROW
        If IsPatientHeader(ws, r) Then FindPatientHeader = r: Exit Function
    Next r
End Function

' A flags row is the lower half of a two-row merge in column A.
Private Function IsFlagsRow(ws As Worksheet, ByVal r As Long) As Boolean
    With ws.Cells(r, "A").MergeArea
        IsFlagsRow = (.Row = r - 1 And .Rows.Count = 2)
    End With
End Function

Private Function IsPatientHeader(ws As Worksheet, ByVal r As Long) As Boolean
    IsPatientHeader = StrComp(Trim$(ws.Cells(r, "A").Value & ""), "Patient", vbTextCompare) = 0
End Function

' Every column of row r except D merges with the new row below it.
Private Sub MergeDown(ws As Worksheet, ByVal r As Long)
    Dim c As Long, m As Range, last As Long
    c = 1
    Do While c <= LAST_TEAM_COL
        If c = 4 Then
            c = c + 1
        Else
            Set m = ws.Cells(r, c).MergeArea
            last = m.Column + m.Columns.Count - 1
            If last > LAST_TEAM_COL Then last = LAST_TEAM_COL
            ws.Range(ws.Cells(r, m.Column), ws.Cells(r + 1, last)).Merge
            c = last + 1
        End If
    Loop
End Sub

' The flags line ("BP:184/95, Pain: 6, Glu 410, X-RAY Chest, ABG") in bold dark red.
' Blank text leaves the cell empty.
Private Sub WriteFlags(c As Range, ByVal text As String)
    c.ClearContents
    c.HorizontalAlignment = xlLeft
    c.VerticalAlignment = xlCenter
    c.WrapText = False
    c.Font.Size = FLAGS_FONT_SIZE
    c.Font.Bold = True
    c.Font.Italic = False
    c.Font.Color = FLAGS_COLOR
    If text <> "" Then c.Value = text
End Sub

' The export row for a Team sheet row: by room, checked against the name; else by name.
Private Function FindPatient(data As Object, ByVal room As String, ByVal nm As String) As Object
    Dim key As Variant
    key = RoomKey(room)
    If data.Exists(key) Then
        If NameKey(data(key)("A")) = NameKey(nm) Then Set FindPatient = data(key): Exit Function
    End If
    For Each key In data.Keys
        If NameKey(data(key)("A")) = NameKey(nm) Then Set FindPatient = data(key): Exit Function
    Next key
End Function

Private Function Field(rec As Object, ByVal nm As String) As String
    If rec Is Nothing Then Exit Function
    If rec.Exists(nm) Then Field = rec(nm)
End Function

'--- write one cell according to the export's conventions ---
'   ""            leave the cell alone
'   {CLEAR}       clear it
'   {IFBLANK}x    write x only if the cell is empty
'   {LINE1}x      replace the first line, keep any later lines (Admit / D/C)
' blankOnly: only write into an empty cell, and never clear.
Private Sub ApplyValue(c As Range, ByVal v As String, Optional ByVal blankOnly As Boolean = False)
    Dim cur As String, p As Long
    If v = "" Then Exit Sub
    If blankOnly Then
        If Len(Trim$(c.Value & "")) > 0 Or v = "{CLEAR}" Then Exit Sub
        If Left$(v, 9) = "{IFBLANK}" Then v = Mid$(v, 10)
    End If
    If v = "{CLEAR}" Then
        c.ClearContents
    ElseIf Left$(v, 9) = "{IFBLANK}" Then
        If Len(Trim$(c.Value & "")) = 0 Then WriteText c, Mid$(v, 10)
    ElseIf Left$(v, 7) = "{LINE1}" Then
        cur = c.Value & ""
        p = InStr(cur, vbLf)
        If p > 0 Then WriteText c, Mid$(v, 8) & Mid$(cur, p) Else WriteText c, Mid$(v, 8) & vbLf
    Else
        WriteText c, v
    End If
End Sub

' Clears A and C:P on one row (column B and any formulas stay).
Private Sub ClearPatientRow(ws As Worksheet, ByVal r As Long)
    Dim c As Range
    For Each c In Union(ws.Cells(r, "A"), ws.Range(ws.Cells(r, "C"), ws.Cells(r, "P"))).Cells
        If c.MergeCells Then
            If c.Address = c.MergeArea.Cells(1, 1).Address And Not c.HasFormula Then c.MergeArea.ClearContents
        ElseIf Not c.HasFormula Then
            c.ClearContents
        End If
    Next c
End Sub

' The therapist marks dialysis-room rows in column D; those rows are left alone.
Private Function IsDialysisRow(ws As Worksheet, ByVal r As Long) As Boolean
    IsDialysisRow = InStr(1, ws.Cells(r, "D").Value & "", "DIALYSIS ROOM", vbTextCompare) > 0
End Function

' True if A or C:P has any typed-in text (formulas don't count).
Private Function RowHasText(ws As Worksheet, ByVal r As Long) As Boolean
    Dim c As Range
    For Each c In Union(ws.Cells(r, "A"), ws.Range(ws.Cells(r, "C"), ws.Cells(r, "P"))).Cells
        If Not c.HasFormula And Len(Trim$(c.Value & "")) > 0 Then RowHasText = True: Exit Function
    Next c
End Function

' Team stays a number; anything Excel would turn into a date/number stays text.
Private Sub WriteText(c As Range, ByVal v As String)
    If c.Column = 13 And IsNumeric(v) Then
        c.Value = CLng(v)
    ElseIf (IsDate(v) Or IsNumeric(v)) And c.NumberFormat <> "@" Then
        c.Value = "'" & v
    Else
        c.Value = v
    End If
End Sub

Private Function RoomKey(ByVal b As String) As String
    Dim p As Long
    b = Replace(b, vbCr, "")
    p = InStr(b, vbLf)
    If p > 0 Then b = Left$(b, p - 1)
    RoomKey = UCase$(Trim$(b))
End Function

' "Smith, John A (64M)" / "SMITH, JOHN" / "Smith, John "Jack"(64M)"  ->  "SMITH|JOHN"
Private Function NameKey(ByVal n As String) As String
    Dim p As Long, last As String, first As String
    p = InStr(n, "(")
    If p > 0 Then n = Left$(n, p - 1)
    n = UCase$(Trim$(Replace(Replace(n, """", " "), vbLf, " ")))
    p = InStr(n, ",")
    If p = 0 Then NameKey = n: Exit Function
    last = Trim$(Left$(n, p - 1))
    first = Trim$(Mid$(n, p + 1))
    p = InStr(first, " ")
    If p > 0 Then first = Left$(first, p - 1)
    NameKey = last & "|" & first
End Function

Private Function OneLine(ByVal s As String) As String
    OneLine = Replace(Replace(s, vbCr, ""), vbLf, " ")
End Function

Private Function Unescape(ByVal s As String) As String
    s = Replace(s, "\\", Chr$(1))
    s = Replace(s, "\n", vbLf)
    Unescape = Replace(s, Chr$(1), "\")
End Function

Private Function ClipboardText() As String
    On Error Resume Next
    With CreateObject("New:{1C3B4210-F441-11CE-B9EA-00AA006B1A69}")
        .GetFromClipboard
        ClipboardText = .GetText(1)
    End With
End Function

Private Function ReadUtf8(ByVal path As String) As String
    With CreateObject("ADODB.Stream")
        .Type = 2
        .Charset = "utf-8"
        .Open
        .LoadFromFile path
        ReadUtf8 = .ReadText
        .Close
    End With
    If Left$(ReadUtf8, 1) = ChrW$(&HFEFF) Then ReadUtf8 = Mid$(ReadUtf8, 2)
End Function
