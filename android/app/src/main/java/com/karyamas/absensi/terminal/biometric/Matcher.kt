package com.karyamas.absensi.terminal.biometric

import kotlin.math.sqrt

data class MatcherOptions(
    val matchThreshold: Float = 0.60f,
    val ambiguityMargin: Float = 0.08f,
)

data class MatchCandidate(val employeeId: String, val score: Float)

sealed class IdentifyOutcome {
    data class Matched(val employeeId: String, val top1: Float, val top2: Float?, val margin: Float) : IdentifyOutcome()
    data class Ambiguous(val top1EmployeeId: String, val top1: Float, val top2EmployeeId: String?, val top2: Float?, val margin: Float) : IdentifyOutcome()
    data class Unknown(val top1: Float?, val top2: Float?) : IdentifyOutcome()
}

class FaceMatcher1toN {
    fun identify(query: FloatArray, employees: List<EmployeeTemplate>, options: MatcherOptions = MatcherOptions()): IdentifyOutcome {
        val qNorm = norm(query)
        if (qNorm == 0f || employees.isEmpty()) return IdentifyOutcome.Unknown(null, null)
        val scored = employees.mapNotNull { emp ->
            var best = Float.NEGATIVE_INFINITY
            for (vec in emp.embeddings) {
                if (vec.size != query.size) continue
                val vNorm = norm(vec)
                if (vNorm == 0f) continue
                var dot = 0.0
                for (i in query.indices) dot += query[i].toDouble() * vec[i]
                val sim = (dot / (qNorm.toDouble() * vNorm)).toFloat()
                if (sim > best) best = sim
            }
            if (best == Float.NEGATIVE_INFINITY) null else MatchCandidate(emp.employeeId, best)
        }.sortedByDescending { it.score }

        if (scored.isEmpty()) return IdentifyOutcome.Unknown(null, null)
        val top1 = scored[0]
        val top2 = scored.getOrNull(1)
        val margin = if (top2 == null) 1f else top1.score - top2.score

        if (top1.score < options.matchThreshold) {
            return IdentifyOutcome.Unknown(top1.score, top2?.score)
        }
        if (top2 != null && margin < options.ambiguityMargin) {
            return IdentifyOutcome.Ambiguous(top1.employeeId, top1.score, top2.employeeId, top2.score, margin)
        }
        return IdentifyOutcome.Matched(top1.employeeId, top1.score, top2?.score, margin)
    }

    private fun norm(v: FloatArray): Float {
        var sum = 0.0
        for (x in v) sum += x.toDouble() * x
        return sqrt(sum).toFloat()
    }
}
