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
' Column D (Precautions/Diagnosis) gets the PT/OT eval's Past Medical History comments, or
' "*****  New Admit  *****" while there's no PT/OT eval, but only when D is empty or still
' says New Admit / New Eval. AMU-Psych patients get Team 3 in M. Patients on PT/OT with no
' team in M get Team 1 or 2 by load (within 1: women to Team 2, men to Team 1).
' After a clean update it keeps the export's Team sheet values (code status, holds, flags,
' mobility) and runs BuildTeamSheets (module Team_Sheets), which lays out Team 1-4.
' Run_All_Macros / Schedule_By_Teams are no longer run; they stay in the workbook.
' A patient who left the census and had a team (column M) is logged for the Team
' sheets' Discharged section before the row is cleared.
'**************************************************************************

Private Const TAG As String = "#WELLSKY-SCHEDULE"
Private Const MAX_ROW As Long = 200
Private Const LAST_SCHED_COL As Long = 16         ' P, last patient column on the schedule sheets
Private Const NEW_ADMIT_TEXT As String = "*****  New Admit  *****"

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
    Dim fillBlanks As Boolean, blankOnly As Boolean, finishMsg As String, teamMsg As String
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
    ' Recent discharges (dc=...) for the Team sheets' Discharged section.
    hdr = Split(lines(0), vbTab)
    TS_SetDischarges ""
    For j = 0 To UBound(hdr)
        If Left$(hdr(j), 3) = "dc=" Then TS_SetDischarges Unescape(Mid$(hdr(j), 4))
    Next j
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
        rk = item(0) & "|" & item(1)
        res = outcome(rk)
        If res(0) = "gone" Then TS_LogDischarge ws.Cells(CLng(item(1)), "A").Value & "", CStr(item(2)), ws.Cells(CLng(item(1)), "M").Value
        ClearPatientRow ws, CLng(item(1))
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
                ' Precautions/Diagnosis backup: only into an empty D or one that says New Admit / New Eval.
                FillDiagnosis ws.Cells(r, "D"), RecVal(rec, "dx"), RecVal(rec, "newAdmit") = "1"
                ' Geri-psych (AMU-Psych) patients are Team 3; a 4 typed in by hand stays.
                If ws Is shAMUPsych Then
                    If Trim$(ws.Cells(r, "M").Value & "") <> "4" And Not ws.Cells(r, "M").HasFormula Then ws.Cells(r, "M").Value = 3
                End If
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
            If res(0) = "gone" Then TS_LogDischarge ws.Cells(CLng(item(1)), "A").Value & "", CStr(item(2)), ws.Cells(CLng(item(1)), "M").Value
            ClearPatientRow ws, CLng(item(1))
            cleared = cleared + 1
            If res(0) = "gone" Then clearedList = clearedList & vbLf & "   " & item(2) & ":  " & IIf(item(3) = "", "(no name)", OneLine(item(3)))
        End If
    Next item

    For Each item In data.Keys
        If Not seen.Exists(item) Then notOnSheet = notOnSheet & vbLf & "   " & item & ":  " & data(item)("A")
    Next item

    '--- 6. Patients on therapy with no team yet go to Team 1 or 2, keeping the loads even ---
    teamMsg = BalanceTeams(tgt)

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
    msg = msg & teamMsg & finishMsg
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

'--- after the update: the Team sheets ---
Private Function FinishSchedule(data As Object) As String
    On Error GoTo Fail
    TS_SaveImport data
    FinishSchedule = BuildTeamSheetsQuiet()
    shPatientRooms.Activate
    Exit Function
Fail:
    FinishSchedule = vbLf & vbLf & "Team sheets stopped on an error: " & Err.Description
End Function

'--- Precautions/Diagnosis backup and team balancing ---

' D gets the eval's Past Medical History comments, or the New Admit banner while the
' patient has no PT/OT eval, but only when D is empty or still says New Admit / New Eval.
Private Sub FillDiagnosis(c As Range, ByVal dx As String, ByVal newAdmit As Boolean)
    Dim cur As String, v As String
    If c.HasFormula Then Exit Sub
    cur = Trim$(c.Value & "")
    If cur <> "" And InStr(1, cur, "new admit", vbTextCompare) = 0 And InStr(1, cur, "new eval", vbTextCompare) = 0 Then Exit Sub
    If newAdmit Then v = NEW_ADMIT_TEXT Else v = Trim$(dx)
    If v = "" Or v = cur Then Exit Sub
    c.Value = "'" & v
End Sub

' Every named row on 1st Med / 2nd Med with PT or OT (F or G = Y) and no team in M gets
' Team 1 or 2: the team with fewer patients, but when the counts are within 1, women go
' to Team 2 and men to Team 1. AMU-Psych is Team 3 and isn't balanced. Returns the summary.
Private Function BalanceTeams(tgt As Variant) As String
    Dim s As Long, r As Long, ws As Worksheet, n(1 To 2) As Long, t As Long, todo As Collection
    Dim item As Variant, sx As String, out As String, m As String
    Set todo = New Collection
    For s = 0 To UBound(tgt)
        Set ws = tgt(s)
        For r = 3 To MAX_ROW
            If UCase$(Trim$(ws.Cells(r, "B").Value & "")) = "RM#" Then Exit For
            If Len(Trim$(ws.Cells(r, "A").Value & "")) > 0 And Not IsDialysisRow(ws, r) Then
                m = Trim$(ws.Cells(r, "M").Value & "")
                If m = "1" Or m = "2" Then
                    n(CLng(m)) = n(CLng(m)) + 1
                ElseIf m = "" And Not ws Is shAMUPsych And Not ws.Cells(r, "M").HasFormula Then
                    If UCase$(Left$(Trim$(ws.Cells(r, "F").Value & ""), 1)) = "Y" Or _
                       UCase$(Left$(Trim$(ws.Cells(r, "G").Value & ""), 1)) = "Y" Then todo.Add Array(s, r)
                End If
            End If
        Next r
    Next s
    For Each item In todo
        Set ws = tgt(item(0))
        r = item(1)
        sx = SexOf(ws.Cells(r, "A").Value & "")
        If Abs(n(1) - n(2)) <= 1 And sx = "F" Then
            t = 2
        ElseIf Abs(n(1) - n(2)) <= 1 And sx = "M" Then
            t = 1
        ElseIf n(2) < n(1) Then
            t = 2
        Else
            t = 1
        End If
        ws.Cells(r, "M").Value = t
        n(t) = n(t) + 1
        out = out & vbLf & "   " & RoomKey(ws.Cells(r, "B").Value & "") & ":  " & OneLine(ws.Cells(r, "A").Value & "") & "  ->  Team " & t
    Next item
    BalanceTeams = vbLf & vbLf & "Team load: Team 1 = " & n(1) & ", Team 2 = " & n(2)
    If out <> "" Then BalanceTeams = BalanceTeams & vbLf & "Given a team:" & out
End Function

' "Smith, Ann (64F)" -> "F"
Private Function SexOf(ByVal nm As String) As String
    Dim p As Long, q As Long, x As String
    p = InStrRev(nm, "(")
    If p = 0 Then Exit Function
    q = InStr(p, nm, ")")
    If q = 0 Then Exit Function
    x = UCase$(Right$(Trim$(Mid$(nm, p + 1, q - p - 1)), 1))
    If x = "F" Or x = "M" Then SexOf = x
End Function

Private Function RecVal(rec As Object, ByVal nm As String) As String
    If rec.Exists(nm) Then RecVal = rec(nm)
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
