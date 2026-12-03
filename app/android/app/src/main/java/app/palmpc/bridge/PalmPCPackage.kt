package app.palmpc.bridge

import com.facebook.react.BaseReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.module.model.ReactModuleInfo
import com.facebook.react.module.model.ReactModuleInfoProvider

class PalmPCPackage : BaseReactPackage() {

    override fun getModule(
        name: String,
        reactContext: ReactApplicationContext,
    ): NativeModule? = when (name) {
        PalmNetModule.NAME -> PalmNetModule(reactContext)
        else -> null
    }

    override fun getReactModuleInfoProvider(): ReactModuleInfoProvider =
        ReactModuleInfoProvider {
            mapOf(
                PalmNetModule.NAME to ReactModuleInfo(
                    PalmNetModule.NAME,
                    PalmNetModule::class.java.name,
                    false,
                    false,
                    false,
                    true,
                ),
            )
        }
}
